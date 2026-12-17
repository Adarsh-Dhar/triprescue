// Random failure sequences against the REAL server, worker and provider code, with a fake clock.
// npm run chaos -- --runs=10000        replay one: npm run chaos -- --seed=123
import { tmpdir } from 'node:os';
Object.assign(process.env, { CHAOS: '1', LEDGER: ':memory:' });
const arg = (n: string) => process.argv.find(a => a.startsWith(`--${n}=`))?.split('=')[1];

let now = Date.parse('2026-12-20T10:00:00Z');
const Real = Date;
globalThis.Date = class extends Real {
  constructor(...a: any[]) { super(...((a.length ? a : [now]) as [number])); }
  static override now() { return now; }
} as DateConstructor;
console.error = console.warn = () => {};
globalThis.fetch = async () => { throw new Error('no network in chaos tests'); }; // never calls Gemini

const { net } = await import('./api.js');
const { handler, snapshot } = await import('./provider.js');
const { routes } = await import('./server.js');
const { tick, deps } = await import('./worker.js');
const { actions } = await import('./db.js');
process.chdir(tmpdir()); // resolved cases are written here, not into the repo

net.fetch = ((url: string, init?: { body?: string }) => new Promise((resolve, reject) => {
  const u = new URL(url);
  const req = { url: u.pathname + u.search, socket: { destroy: () => reject(new Error('reply lost')) },
    async *[Symbol.asyncIterator]() { if (init?.body) yield init.body; } };
  let status = 200;
  const res = { writeHead: (c: number) => { status = c; },
    end: (s: string) => resolve({ ok: status < 400, status, json: async () => JSON.parse(s) } as Response) };
  void (handler as any)(req, res);
})) as typeof fetch;
deps.crash = () => { throw new Error('worker crashed'); };
deps.read = (async (m: string) => { // stand-in for Gemini: reads the mock message format
  const x = /PNR (\d+), train (\d+), journey ([\d-]+), passenger ([A-Z &]+), fare Rs (\d+), booked (\S+)/.exec(m);
  return x && { pnr: x[1]!, train: x[2]!, date: x[3]!, passengers: x[4]!.split(' & '), fare: Number(x[5]), boughtAt: x[6]!, status: 'confirmed' as const };
}) as typeof deps.read;

async function run(seed: number) {
  let x = seed;
  const rnd = (n: number) => { x = (x + 0x6d2b79f5) | 0; let t = Math.imul(x ^ (x >>> 15), 1 | x); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) % n; };
  const sids = ['a', 'b'].map(c => c + seed.toString(16).padStart(31, '0'));
  const log: string[] = [];
  const call = async (route: string, body: any, sid: string) => {
    try { await routes[route]!(body, sid); }
    catch (e) { if (e instanceof TypeError || e instanceof ReferenceError) throw e; } // refusals are fine
  };
  const view = (sid: string) => JSON.stringify([actions(sid), snapshot(sid)]);
  const check = (sid: string): string | null => {
    const w = snapshot(sid), mine = actions(sid);
    const book = mine.find(a => a.kind === 'book');
    if (w.bookings.filter((b: any) => b.kind === 'book').length > 1) return 'two new bookings';
    if (w.charges.length > 1) return 'money taken twice';
    if (book?.status === 'confirmed') {
      if (!w.bookings.some((b: any) => b.id === book.request_id)) return 'confirmed without a booking';
      if (!mine.some(a => a.kind === 'refund')) return 'refund not queued';
    }
    return null;
  };
  for (const s of sids) await call('POST /api/trips/delay', { minutes: 180 }, s);
  for (let step = 0; step < 30; step++) {
    const sid = sids[rnd(2)]!, other = sids.find(s => s !== sid)!;
    const booked = snapshot(sid).bookings.some((b: any) => b.kind === 'book');
    const ops: [string, string, any][] = [
      ['approve', 'POST /api/options/approve', { code: rnd(2) ? '12916 Ashram Exp (mock)' : '12958 SJ Rajdhani (mock)' }],
      ['fault', 'POST /api/chaos', { type: ['timeout', 'crash', 'lookupDown', 'listDown', 'debitOnly', 'lateEmail'][rnd(6)] }],
      ['event', 'POST /api/events', { type: rnd(2) ? 'ticket' : 'reversal' }],
      ['retry', 'POST /api/actions/retry', {}],
      ['resolve', 'POST /api/actions/resolve', { result: booked ? 'found' : 'not_found' }], // honest at that moment
    ];
    const pick = rnd(9);
    const before = pick < ops.length ? view(other) : '';
    if (pick < ops.length) { const [n, r, b] = ops[pick]!; log.push(`${sid[0]} ${n} ${JSON.stringify(b)}`); await call(r, b, sid); }
    else { now += [3, 20, 60, 600][rnd(4)]! * 1000; log.push('tick'); await tick(); }
    if (before && view(other) !== before) return { bad: 'one visitor changed another', log };
    for (const s of sids) { const bad = check(s); if (bad) return { bad, log }; }
  }
  for (let i = 0; i < 20; i++) { now += 600000; await tick(); } // let everything settle
  const stuck = sids.some(s => actions(s).some(a => a.status === 'pending'));
  const late = sids.map(check).find(Boolean) ?? (stuck ? 'still pending at the end' : null);
  for (const s of sids) await call('POST /api/reset', {}, s);
  return late ? { bad: late, log } : null;
}

const only = arg('seed');
const runs = Number(arg('runs') ?? 1000);
const found: Record<string, { count: number; seed: number; log: string[] }> = {};
for (let i = 0; i < (only ? 1 : runs); i++) {
  const seed = only ? Number(only) : Number(arg('from') ?? 1) + i;
  const r = await run(seed);
  if (!r) continue;
  (found[r.bad] ??= { count: 0, seed, log: r.log }).count++;
}
console.log(`provider rejects repeat IDs: ${!process.env.NO_DEDUPE}; runs: ${only ? 1 : runs}`);
for (const [bad, f] of Object.entries(found)) console.log(`BROKEN: ${bad} in ${f.count} runs, first seed ${f.seed}${only ? '\n  ' + f.log.join('\n  ') : ''}`);
if (!Object.keys(found).length) console.log('no rule broken');
process.exit(Object.keys(found).length ? 1 : 0);
