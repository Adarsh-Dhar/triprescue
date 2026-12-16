import http from 'node:http';
import { readFileSync } from 'node:fs';
import { db, get, set, actions, add } from './db.js';
import { provider } from './api.js';
import { rank, parse } from './gemini.js';
const sample = {
    flight: { code: '6E 2045 (sample)', from: 'Bhubaneswar', to: 'Delhi', arrive: '2027-01-10T15:00:00+05:30' },
    train: { code: '12015 Ajmer Shatabdi (sample)', from: 'Delhi', to: 'Jaipur', depart: '2027-01-10T17:30:00+05:30', fare: 1000 },
};
const TRANSFER = 90, BUDGET = 800, MAX_FARE = 3000; // minutes airport to station; max extra rupees; cap total spend. CONFUSED: tune all.
const state = async (sid) => {
    const trip = get(sid + ':trip', sample);
    const delay = get(sid + ':delay', 0);
    const mine = actions(sid);
    const eta = Date.parse(trip.flight.arrive) + delay * 60000;
    const buffer = Math.round((Date.parse(trip.train.depart) - eta) / 60000);
    return {
        trip, confirmed: get(sid + ':confirmed', true), delay, eta, buffer,
        risk: buffer < TRANSFER,
        budget: BUDGET,
        options: get(sid + ':options', []),
        searched: get(sid + ':searched', false),
        actions: mine,
        trace: get(sid + ':trace', []),
        bookings: await provider(`/bookings?sid=${sid}`),
        refund: get(sid + ':received', false)
            ? 'received'
            : mine.find(a => a.kind === 'refund')?.status === 'confirmed'
                ? 'requested'
                : 'expected',
    };
};
const reset = async (sid) => {
    db.prepare('DELETE FROM actions WHERE id LIKE ?').run(sid + ':%');
    db.prepare('DELETE FROM kv WHERE k LIKE ?').run(sid + ':%');
    await provider('/reset', { sid });
};
const routes = {
    'GET /api': async () => ({
        name: 'triprescue',
        description: 'Recovers a self-booked flight + train journey. POST routes return the new state.',
        routes: [
            'GET  /api/state              current trip, risk, options, ledger, bookings, refund',
            'POST /api/trips/parse        {text}  extract flight+train from pasted tickets (uses Gemini)',
            'POST /api/trips/confirm      {fare?}  confirm parsed tickets; optionally correct the fare',
            'POST /api/trips/delay        {minutes}  delay the flight, recompute risk and ranked options',
            'POST /api/options/approve    {code}  queue a booking for a ranked train option',
            'POST /api/chaos              {type}  inject a fault: timeout | crash | lookupDown',
            'POST /api/actions/retry      requeue needs_human actions for this session',
            'POST /api/refund/received    mark the old-ticket refund as received',
            'POST /api/reset              wipe this session\'s trip, ledger rows and provider state',
        ],
    }),
    'GET /api/state': async (_b, sid) => state(sid),
    'POST /api/trips/parse': async ({ text }, sid) => {
        const t = await parse(String(text ?? '').slice(0, 4000));
        await reset(sid);
        set(sid + ':trip', t);
        set(sid + ':confirmed', false); // AI-read tickets wait for the traveller to confirm
    },
    'POST /api/trips/confirm': async ({ fare }, sid) => {
        const t = get(sid + ':trip', null);
        if (!t)
            throw new Error('No tickets parsed yet');
        if (fare !== undefined) {
            const f = Number(fare);
            if (!Number.isFinite(f) || f < 0 || f > 10000)
                throw new Error('Fare must be a number between 0 and 10000');
            t.train.fare = f;
            set(sid + ':trip', t);
        }
        set(sid + ':confirmed', true);
    },
    'POST /api/trips/delay': async ({ minutes }, sid) => {
        if (!get(sid + ':confirmed', true))
            throw new Error('Confirm your tickets first');
        set(sid + ':delay', Number(minutes) || 0);
        const s = await state(sid);
        const trains = await provider('/trains');
        const ok = trains.filter(t => !t.soldOut && (Date.parse(t.depart) - s.eta) / 60000 >= TRANSFER && t.fare - s.trip.train.fare <= BUDGET && t.fare <= MAX_FARE);
        set(sid + ':options', s.risk ? await rank(ok) : []);
        set(sid + ':searched', true);
    },
    'POST /api/options/approve': async ({ code }, sid) => {
        const s = await state(sid);
        if (!s.confirmed)
            throw new Error('Confirm your tickets first');
        const o = s.options.find(o => o.code === code && !o.soldOut);
        if (!s.risk || !o)
            throw new Error('Option not available');
        db.prepare("DELETE FROM actions WHERE id=? AND status='failed'").run(sid + ':book');
        // CONFUSED: passenger is a fixed sample name. Take it from the parsed ticket in a real version.
        add(sid + ':book', 'book', { code: o.code, fare: o.fare, oldFare: s.trip.train.fare,
            date: o.depart.slice(0, 10), passenger: 'TEST TRAVELLER', approvedAt: new Date().toISOString() });
    },
    'POST /api/chaos': async ({ type }, sid) => {
        await provider('/fault', { type, sid });
    },
    'POST /api/actions/retry': async (_b, sid) => {
        db.prepare("UPDATE actions SET status='pending', checks=0, attempts=1 WHERE status='needs_human' AND id LIKE ?")
            .run(sid + ':%');
    },
    'POST /api/refund/received': async (_b, sid) => {
        if ((await state(sid)).refund === 'requested')
            set(sid + ':received', true);
    },
    'POST /api/reset': async (_b, sid) => reset(sid),
};
http.createServer(async (req, res) => {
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
            let body = {};
            if (req.method === 'POST') {
                let raw = '';
                for await (const c of req) {
                    raw += c;
                    if (raw.length > 1e4)
                        throw new Error('Too large');
                }
                body = raw ? JSON.parse(raw) : {};
            }
            const handler = routes[req.method + ' ' + url.pathname];
            if (!handler)
                throw new Error(`Unknown route: ${req.method} ${url.pathname}`);
            const out = await handler(body, sid);
            // Mutating POSTs return the fresh state so callers (UI or agent) see the result.
            return res.end(JSON.stringify(out ?? (await state(sid))));
        }
        res.writeHead(404);
        res.end(JSON.stringify({ error: 'Not found' }));
    }
    catch (e) {
        res.writeHead(400);
        res.end(JSON.stringify({ error: e instanceof Error ? e.message : 'Error' }));
    }
}).listen(process.env.PORT || 3000);
