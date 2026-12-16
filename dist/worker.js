import { investigate } from './investigator.js';
import { chooseSource } from './gemini.js';
import { db, get, set, actions, add } from './db.js';
import { execute } from './recovery.js';
import { provider } from './api.js';
const api = {
    investigate: async (id) => {
        const r = await investigate(id, s => provider(`/evidence?source=${s}&id=${id}`), chooseSource);
        const key = id.split('_')[0] + ':trace';
        set(key, [...get(key, []), ...r.trace].slice(-12));
        return r.verdict;
    },
    lookup: async (id) => (await provider(`/lookup?id=${id}`)).found,
    call: async (kind, payload, id) => {
        const r = await provider('/act', { kind, payload: JSON.parse(payload), id });
        if (r.crash)
            process.exit(1); // injected crash: booked, but ledger not yet updated
    },
};
const save = (a, patch) => {
    // Queue the refund BEFORE marking the booking done, so a crash between cannot lose it.
    // CONFUSED: refund amount is a made-up 60% of the old fare. Real rules vary.
    if (a.id.endsWith(':book') && patch.status === 'confirmed')
        add(a.id.replace(':book', ':refund'), 'refund', {
            code: 'Old ticket refund',
            amount: JSON.parse(a.payload).oldFare * 0.6,
        });
    for (const [k, v] of Object.entries(patch))
        db.prepare(`UPDATE actions SET ${k}=? WHERE id=?`).run(v, a.id);
};
while (true) {
    for (const a of actions().filter(a => a.status === 'pending'))
        await execute(a, api, save).catch(e => console.error(e));
    await new Promise(r => setTimeout(r, 2500));
}
