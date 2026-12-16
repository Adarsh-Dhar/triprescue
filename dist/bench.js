// 100 seeded failure runs: recovery layer vs a retrying agent without idempotency keys.
// Runs each agent against a provider with and without repeat-ID rejection.
import { execute } from './recovery.js';
const FAULTS = ['none', 'lostReply', 'notSent', 'crash', 'lookupDown'];
class Crash extends Error {
}
function world(fault, dedupe) {
    const w = {
        booked: [],
        fired: false,
        lookup: async (id) => {
            if (fault === 'lookupDown')
                throw new Error('down');
            return w.booked.includes(id);
        },
        call: async (_k, _p, id) => {
            const f = w.fired ? 'none' : fault;
            w.fired = true;
            if (f === 'notSent')
                throw new Error('timeout');
            if (!dedupe || !w.booked.includes(id))
                w.booked.push(id);
            if (f === 'crash')
                throw new Crash();
            if (f === 'lostReply' || f === 'lookupDown')
                throw new Error('timeout');
        },
    };
    return w;
}
async function ours(w) {
    const a = { request_id: 'r1', kind: 'book', payload: '{}', status: 'pending', attempts: 0, checks: 0 };
    // execute() sees a Crash as a lost reply; either way the next pass starts from the saved row.
    for (let i = 0; i < 10 && a.status === 'pending'; i++)
        await execute(a, w, (x, p) => Object.assign(x, p));
    return a.status;
}
async function basic(w) {
    for (let i = 0; i < 3; i++)
        try {
            await w.call('book', '{}', 'try' + i);
            return 'confirmed';
        }
        catch { }
    return 'failed';
}
// Fairer baseline: same retries, but one request ID for every attempt.
async function keyed(w) {
    for (let i = 0; i < 3; i++)
        try {
            await w.call('book', '{}', 'r1');
            return 'confirmed';
        }
        catch { }
    return 'failed';
}
for (const dedupe of [false, true]) {
    console.log(`\nProvider rejects repeat IDs: ${dedupe}`);
    for (const [name, agent] of Object.entries({ basic, keyed, triprescue: ours })) {
        const r = { duplicates: 0, notBooked: 0, toHuman: 0, falseFailure: 0 };
        for (let i = 0; i < 100; i++) {
            const w = world(FAULTS[i % FAULTS.length], dedupe);
            const s = await agent(w);
            if (w.booked.length > 1)
                r.duplicates++;
            if (!w.booked.length)
                r.notBooked++;
            if (s === 'needs_human')
                r.toHuman++;
            if (s === 'failed' && w.booked.length)
                r.falseFailure++; // booked, but agent says it failed
        }
        console.log(name, r);
    }
}
