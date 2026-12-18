import http from 'node:http';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { notify } from './notify.js';
import { plan, reject, log, TRANSFER, BUDGET, MAX_FARE, type Prefs, type Proposal } from './agent.js';
import { db, get, set, actions, add, type ActionRow } from './db.js';
import { provider } from './api.js';
import { parse, type Trip, type TrainOption } from './gemini.js';
import { trainRefund, type Money } from './rules.js';
import { actionCard } from './card.js';

const sample: Trip = {
  flight: { code: '6E 2045 (sample)', from: 'Bhubaneswar', to: 'Delhi', arrive: '2027-01-10T15:00:00+05:30' },
  train: { code: '12015 Ajmer Shatabdi (sample)', from: 'Delhi', to: 'Jaipur', depart: '2027-01-10T17:30:00+05:30', fare: 1000, passengers: ['TEST TRAVELLER'] },
};

interface State {
  trip: Trip;
  confirmed: boolean;
  delay: number;
  eta: number;
  buffer: number;
  risk: boolean;
  budget: number;
  prefs: Prefs;
  proposal: Proposal | null;
  events: { at: string; text: string }[];
  monitoring: boolean;
  options: TrainOption[];
  searched: boolean;
  actions: ActionRow[];
  trace: string[];
  bookings: unknown[];
  refund: 'received' | 'requested' | 'expected';
  refundQuote: Money; // what cancelling the held ticket recovers right now, per Indian rules
}

const state = async (sid: string): Promise<State> => {
  const trip = get<Trip>(sid + ':trip', sample);
  const delay = get<number>(sid + ':delay', 0);
  const mine = actions(sid);
  const eta = Date.parse(trip.flight.arrive) + delay * 60000;
  const buffer = Math.round((Date.parse(trip.train.depart) - eta) / 60000);
  return {
    trip, confirmed: get<boolean>(sid + ':confirmed', true), delay, eta, buffer,
    risk: buffer < TRANSFER,
    budget: BUDGET,
    prefs: get<Prefs>(sid + ':prefs', { maxExtra: BUDGET, leaveBy: '23:59' }),
    proposal: get<Proposal | null>(sid + ':proposal', null),
    events: get<{ at: string; text: string }[]>(sid + ':events', []),
    monitoring: timers.has(sid),
    options: get<TrainOption[]>(sid + ':options', []),
    searched: get<boolean>(sid + ':searched', false),
    actions: mine,
    trace: get<string[]>(sid + ':trace', []),
    bookings: await provider<unknown[]>(`/bookings?sid=${sid}`),
    refund: get<boolean>(sid + ':received', false)
      ? 'received'
      : mine.find(a => a.kind === 'refund')?.status === 'confirmed'
        ? 'requested'
        : 'expected',
    refundQuote: trainRefund({ fare: trip.train.fare, departure: trip.train.depart, cancelAt: trip.flight.arrive, count: trip.train.passengers?.length ?? 1 }),
  };
};

const context = async (sid: string) => {
  const s = await state(sid);
  const n = s.trip.train.passengers?.length ?? 1;
  const skip = get<string[]>(sid + ':excluded', []);
  // Mock fares are per person. Budget and cap apply to the group total.
  const trains = (await provider<TrainOption[]>(`/trains?sid=${sid}`)).map(t => ({ ...t, fare: t.fare * n, soldOut: t.soldOut || skip.includes(t.code) }));
  return { s, c: { pax: n, trend: get<'improving' | 'worsening' | 'flat'>(sid + ':trend', 'flat'), eta: s.eta, oldFare: s.trip.train.fare, refund: s.refundQuote.amount, prefs: s.prefs, trains } };
};

const replan = async (sid: string) => {
  const { s, c } = await context(sid);
  set(sid + ':oldDepart', s.trip.train.depart);
  const r = s.risk ? await plan(sid, c) : { options: [], proposal: null };
  set(sid + ':options', r.options.map(o => ({ ...o, netCost: o.fare - s.refundQuote.amount })));
  set(sid + ':proposal', r.proposal);
  set(sid + ':searched', true);
};

// Simulated flight feed: the delay grows and the agent reacts on its own.
const timers = new Map<string, NodeJS.Timeout>();
const stop = (sid: string) => { clearInterval(timers.get(sid)); timers.delete(sid); };
const feeds: Record<string, number[]> = { worsening: [20, 60, 180], recovering: [20, 95, 75, 40] };
const monitor = (sid: string, scenario = 'worsening') => {
  stop(sid);
  const feed = [...(feeds[scenario] ?? feeds.worsening!)];
  timers.set(sid, setInterval(async () => {
    const minutes = feed[0];
    if (minutes === undefined) return stop(sid);
    try {
      const prev = get<number>(sid + ':delay', 0);
      set(sid + ':trend', minutes < prev ? 'improving' : minutes > prev ? 'worsening' : 'flat');
      set(sid + ':delay', minutes);
      const s = await state(sid);
      log(sid, `Monitor: flight now ${minutes} min late, ${s.buffer} min to connect${s.risk ? ' (at risk)' : ''}`);
      if (s.risk && !s.actions.some(a => a.kind === 'book' && a.status !== 'failed')) {
        await replan(sid);
        const p = get<Proposal | null>(sid + ':proposal', null);
        if (p) { log(sid, (await notify(`TripRescue: ${p.advice === 'wait' ? 'delay is shrinking, waiting before rebooking' : 'your connection is at risk'}. Suggested train: ${p.code}.`)) ? 'Telegram alert sent' : 'No Telegram alert (not configured)'); }
      } else if (!s.risk && get<unknown[]>(sid + ':options', []).length) {
        await replan(sid);
        log(sid, 'Delay shrank enough: connection is safe again, no rebooking needed');
      }
      feed.shift();
      if (!feed.length) stop(sid);
    } catch (e) { console.error(e); }
  }, 5000));
};

const reset = async (sid: string) => {
  stop(sid);
  db.prepare('DELETE FROM actions WHERE id LIKE ?').run(sid + ':%');
  db.prepare('DELETE FROM kv WHERE k LIKE ?').run(sid + ':%');
  await provider('/reset', { sid });
};

// Each browser gets its own trip through a cookie. This is isolation for a demo, not login.
// Agents call the same /api routes with their own sid cookie (or none, to get a fresh one).
type Body = Record<string, any>;
type RouteHandler = (body: Body, sid: string) => Promise<unknown>;

export const routes: Record<string, RouteHandler> = {
  'GET /api': async () => ({
    name: 'triprescue',
    description: 'Recovers a self-booked flight + train journey. POST routes return the new state.',
    routes: [
      'GET  /api/state              current trip, risk, options, ledger, bookings, refund',
      'POST /api/trips/parse        {text}  extract flight+train from pasted tickets (uses Gemini)',
      'POST /api/trips/confirm      {fare?, passengers?}  confirm parsed tickets; optionally correct fare and names',
      'POST /api/trips/delay        {minutes}  delay the flight, recompute risk and ranked options',
      'POST /api/options/approve    {code}  queue a booking for a ranked train option',
      'POST /api/chaos              {type}  inject a fault: timeout | crash | lookupDown',
      'POST /api/actions/retry      requeue needs_human actions for this session',
      'POST /api/refund/received    mark the old-ticket refund as received',
      'POST /api/reset              wipe this session\'s trip, ledger rows and provider state',
    ],
  }),
  'GET /api/state': async (_b, sid) => {
    // A failed booking is replanned once, without that train. It still needs a new approval.
    const failed = actions(sid).find(a => a.kind === 'book' && a.status === 'failed');
    if (failed && get<string>(sid + ':replanned', '') !== failed.request_id) {
      set(sid + ':replanned', failed.request_id);
      const code = JSON.parse(failed.payload).code;
      if (failed.note === 'Sold out') set(sid + ':excluded', [...get<string[]>(sid + ':excluded', []), code]);
      log(sid, `Booking ${code} failed (${failed.note}). Replanning.`);
      await replan(sid);
    }
    return withCard(await state(sid));
  },

  'POST /api/monitor/start': async ({ scenario }, sid) => {
    if (!get<boolean>(sid + ':confirmed', true)) throw new Error('Confirm your tickets first');
    log(sid, 'Monitor started');
    monitor(sid, scenario);
  },

  'POST /api/prefs': async ({ maxExtra, leaveBy, goal }, sid) => {
    const m = Number(maxExtra);
    if (!Number.isFinite(m) || m < 0 || m > BUDGET || !/^([01]\d|2[0-3]):[0-5]\d$/.test(leaveBy)) throw new Error(`Extra must be 0 to ${BUDGET}, time HH:MM`);
    set(sid + ':prefs', { maxExtra: m, leaveBy, goal: goal === 'cheapest' ? 'cheapest' : 'fastest' });
    log(sid, `Preference saved: up to Rs ${m} extra, leave by ${leaveBy}`);
    if (get<boolean>(sid + ':searched', false)) await replan(sid);
  },

  'POST /api/trips/parse': async ({ text }, sid) => {
    const t = await parse(String(text ?? '').slice(0, 4000));
    await reset(sid);
    set(sid + ':trip', t);
    set(sid + ':confirmed', false); // AI-read tickets wait for the traveller to confirm
  },

  'POST /api/trips/confirm': async ({ fare, passengers }, sid) => {
    const t = get<Trip | null>(sid + ':trip', null);
    if (!t) throw new Error('No tickets parsed yet');
    if (fare !== undefined) {
      const f = Number(fare);
      if (!Number.isFinite(f) || f < 0 || f > 40000) throw new Error('Fare must be a number between 0 and 40000');
      t.train.fare = f;
      set(sid + ':trip', t);
    }
    if (passengers !== undefined) {
      const list = String(passengers).split(',').map(n => n.trim().toUpperCase()).filter(Boolean);
      if (!list.length || list.length > 4 || new Set(list).size !== list.length) throw new Error('Enter 1 to 4 different names, separated by commas');
      t.train.passengers = list;
      set(sid + ':trip', t);
    }
    set(sid + ':confirmed', true);
  },

  'POST /api/trips/delay': async ({ minutes }, sid) => {
    if (!get<boolean>(sid + ':confirmed', true)) throw new Error('Confirm your tickets first');
    stop(sid);
    set(sid + ':delay', Number(minutes) || 0);
    await replan(sid);
  },

  'POST /api/options/approve': async ({ code }, sid) => {
    const s = await state(sid);
    if (!s.confirmed) throw new Error('Confirm your tickets first');
    const o = s.options.find(o => o.code === code && !o.soldOut);
    const { c } = await context(sid);
    const now = c.trains.find(t => t.code === code);
    if (!s.risk || !o || !now || reject(now, c)) throw new Error('Option not available'); // recheck at approval time
    log(sid, `You approved ${code}`);
    db.prepare("DELETE FROM actions WHERE id=? AND status='failed'").run(sid + ':book');
    // CONFUSED: passenger is a fixed sample name. Take it from the parsed ticket in a real version.
    // CONFUSED: sample trains are in 2027, so the demo pretends departure is 61 minutes away.
    // A real version uses o.depart.
    const departs = new Date(Date.now() + Number(process.env.DEMO_MINUTES_LEFT || 61) * 60000).toISOString();
    add(sid + ':book', 'book', { departs, code: o.code, fare: o.fare, oldFare: s.trip.train.fare, cancelAt: s.trip.flight.arrive,
      oldDeparts: s.trip.train.depart, oldClass: 'SL',
      date: o.depart.slice(0, 10), passengers: s.trip.train.passengers ?? ['TEST TRAVELLER'], approvedAt: new Date().toISOString() });
  },

  'POST /api/chaos': async ({ type }, sid) => {
    await provider('/fault', { type, sid });
  },

  'POST /api/events': async ({ type }, sid) => {
    await provider('/event', { type, sid });
  },

  // A human's answer becomes a test case. It never changes the rules by itself.
  'POST /api/actions/resolve': async ({ result }, sid) => {
    const a = actions(sid).find(a => a.kind === 'book' && a.status === 'needs_human');
    if (!a || (result !== 'found' && result !== 'not_found')) throw new Error('Nothing to resolve');
    const p = JSON.parse(a.payload);
    const inbox = await provider<{ text: string }[]>(`/evidence?source=inbox&id=${a.request_id}`);
    const fake = new Map<string, string>(); // mask PNRs, keeping distinct ones distinct
    const mask = (t: string) => t.replace(/\b\d{10}\b/g, x => fake.get(x) ?? fake.set(x, String(9000000000 + fake.size)).get(x)!);
    mkdirSync('cases', { recursive: true });
    writeFileSync(`cases/${Date.now()}.json`, JSON.stringify({
      expected: { train: String(p.code).split(' ')[0], date: p.date, passengers: p.passengers ?? (p.passenger ? [p.passenger] : []), fare: p.fare, since: p.approvedAt },
      inbox: inbox.map(m => ({ ...m, text: mask(m.text) })),
      trace: get<string[]>(sid + ':trace', []).map(mask),
      answer: result,
    }, null, 2));
    if (result === 'not_found') {
      // A debit that has not come back means a ticket can still appear: do not allow a new purchase yet.
      const bank = await provider<string[]>(`/evidence?source=statement&id=${a.request_id}`);
      if (bank.includes(a.request_id) && !bank.includes('reversed:' + a.request_id))
        throw new Error('Money is still debited for that booking. Get it back before buying again.');
    }
    db.prepare('UPDATE actions SET status=?, note=? WHERE id=?')
      .run(result === 'found' ? 'confirmed' : 'failed', 'Resolved by traveller: ' + result, a.id);
    if (result === 'found') {
      const quote = trainRefund({ fare: p.oldFare, departure: p.oldDeparts ?? p.departs, cancelAt: p.cancelAt, travelClass: p.oldClass ?? 'SL', count: p.passengers?.length ?? 1 });
      add(sid + ':refund', 'refund', { code: 'Old ticket refund', amount: quote.amount, rule: quote.label });
    }
  },

  'POST /api/actions/retry': async (_b, sid) => {
    db.prepare("UPDATE actions SET status='pending', checks=0, attempts=3 WHERE status='needs_human' AND id LIKE ?")
      .run(sid + ':%');
  },

  'POST /api/refund/received': async (_b, sid) => {
    if ((await state(sid)).refund === 'requested') set(sid + ':received', true);
  },

  'POST /api/reset': async (_b, sid) => reset(sid),
};

const withCard = (s: Awaited<ReturnType<typeof state>>) => ({
  ...s,
  card: s.searched ? actionCard({ risk: s.risk, delay: s.delay, fare: s.trip.train.fare, quote: s.refundQuote, options: s.options }) : null,
});

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://x');
    let sid = /(?:^|; )sid=([0-9a-f]{32})/.exec(req.headers.cookie ?? '')?.[1];
    if (!sid) {
      sid = crypto.randomUUID().replaceAll('-', '');
      res.setHeader('set-cookie', `sid=${sid}; Path=/; HttpOnly; SameSite=Lax`);
    }
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      return res.end(readFileSync(new URL('../public/index.html', import.meta.url)));
    }
    if (url.pathname.startsWith('/api')) {
      let body: Body = {};
      if (req.method === 'POST') {
        let raw = '';
        for await (const c of req) {
          raw += c;
          if (raw.length > 1e4) throw new Error('Too large');
        }
        body = raw ? (JSON.parse(raw) as Body) : {};
      }
      const handler = routes[req.method + ' ' + url.pathname];
      if (!handler) throw new Error(`Unknown route: ${req.method} ${url.pathname}`);
      const out = await handler(body, sid);
      // Mutating POSTs return the fresh state so callers (UI or agent) see the result.
      return res.end(JSON.stringify(out ?? withCard(await state(sid))));
    }
    res.writeHead(404);
    res.end(JSON.stringify({ error: 'Not found' }));
  } catch (e) {
    res.writeHead(400);
    res.end(JSON.stringify({ error: e instanceof Error ? e.message : 'Error' }));
  }
});
if (!process.env.CHAOS) server.listen(process.env.PORT || 3000);
