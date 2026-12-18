import { investigate } from './investigator.js';
import { log } from './agent.js';
import { readTicket, chooseSource } from './gemini.js';
import { db, get, set, actions, add } from './db.js';
import { trainRefund } from './rules.js';
import { plan } from './deadline.js';
import { execute } from './recovery.js';
import { provider } from './api.js';
// Cache successful reads so repeat checks do not burn Gemini quota.
const cache = new Map();
const read = async (text) => {
    const t = cache.get(text) ?? await readTicket(text);
    cache.set(text, t);
    return t;
};
const choose = async (left, trace) => process.env.GEMINI_API_KEY ? chooseSource(left, trace) : left[0];
export const deps = { read, choose, crash: () => process.exit(1) };
const api = {
    askHuman: (payload) => {
        const d = JSON.parse(payload).departs;
        return d ? plan(d).askHuman : undefined;
    },
    investigate: async (id) => {
        const p = JSON.parse(actions().find(a => a.request_id === id)?.payload ?? '{}');
        const expected = { train: String(p.code).split(' ')[0], date: p.date, passengers: p.passengers ?? (p.passenger ? [p.passenger] : []), fare: p.fare, since: p.approvedAt };
        const r = await investigate(id, expected, s => provider(`/evidence?source=${s}&id=${id}`), deps.read, deps.choose);
        const key = id.split('_')[0] + ':trace';
        set(key, r.trace);
        return r.verdict;
    },
    debited: async (id) => (await provider(`/evidence?source=statement&id=${id}`)).includes(id),
    lookup: async (id) => (await provider(`/lookup?id=${id}`)).found,
    call: async (kind, payload, id) => {
        const r = await provider('/act', { kind, payload: JSON.parse(payload), id });
        if (r.crash)
            deps.crash(); // injected crash: booked, but ledger not yet updated
    },
};
const save = (a, patch) => {
    // Queue the refund BEFORE marking the booking done, so a crash between cannot lose it.
    // The amount comes from Indian cancellation rules, not a flat percentage.
    if (a.id.endsWith(':book') && patch.status === 'confirmed') {
        const p = JSON.parse(a.payload);
        const trip = get(a.id.split(':')[0] + ':trip', undefined);
        const quote = trainRefund({
            fare: p.oldFare ?? trip?.train.fare ?? 0,
            departure: p.oldDeparts ?? trip?.train.depart ?? p.departs,
            travelClass: p.oldClass ?? 'SL',
            count: p.passengers?.length ?? 1,
            cancelAt: p.cancelAt,
        });
        add(a.id.replace(':book', ':refund'), 'refund', {
            code: 'Old ticket refund',
            amount: quote.amount,
            rule: quote.label,
        });
    }
    if (patch.status && patch.status !== 'pending')
        log(a.id.split(':')[0], `${a.kind}: ${patch.status}. ${patch.note ?? ''}`);
    for (const [k, v] of Object.entries(patch))
        db.prepare(`UPDATE actions SET ${k}=? WHERE id=?`).run(v, a.id);
};
// Wait longer between checks so a late email can arrive.
const waitUntil = new Map();
export async function tick() {
    for (const a of actions().filter(a => a.status === 'pending')) {
        if (Date.now() < (waitUntil.get(a.id) ?? 0))
            continue;
        const before = a.checks;
        await execute(a, api, save).catch(e => console.error(e));
        if (a.checks > before) {
            const d = JSON.parse(a.payload).departs;
            waitUntil.set(a.id, Date.now() + (d ? plan(d).waitMs : 15000));
        }
    }
    // Keep watching stuck bookings until departure. This path never books anything.
    for (const a of actions().filter(a => a.status === 'needs_human' && a.id.endsWith(':book'))) {
        const d = JSON.parse(a.payload).departs;
        if (!d || plan(d).left <= 0 || Date.now() < (waitUntil.get(a.id) ?? 0))
            continue;
        waitUntil.set(a.id, Date.now() + 15000);
        try {
            if ((await api.investigate(a.request_id)) === 'booked') {
                save(a, { status: 'confirmed', note: 'Ticket found later. Stop chasing the debit' });
                continue;
            }
            const bank = await provider(`/evidence?source=statement&id=${a.request_id}`);
            if (bank.includes('reversed:' + a.request_id))
                save(a, { note: 'Money returned. Booking still unproven' });
            else if (bank.includes(a.request_id))
                save(a, { note: 'Debited, no ticket proven. Check now and chase the refund' });
        }
        catch (e) {
            console.error(e);
        }
    }
}
while (!process.env.CHAOS) {
    await tick();
    await new Promise(r => setTimeout(r, 2500));
}
