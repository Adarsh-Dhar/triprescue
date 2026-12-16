// Every run: reply lost AND lookup down. Simulated evidence sources.
import { execute } from './recovery.js';
import { investigate } from './investigator.js';
const CASES = ['clean', 'lateEmail', 'listDown', 'debitOnly', 'allDown'];
for (const on of [false, true]) {
    const r = { duplicates: 0, toHuman: 0, wrongVerdicts: 0 };
    for (let i = 0; i < 100; i++) {
        const c = CASES[i % CASES.length];
        let booked = 0, mail = 0;
        const api = {
            lookup: async () => { throw new Error('down'); },
            call: async () => { if (c !== 'debitOnly')
                booked++; throw new Error('timeout'); },
        };
        if (on)
            api.investigate = async (id) => (await investigate(id, async (s) => {
                if (c === 'allDown' || (s === 'listing' && (c === 'listDown' || c === 'lateEmail')))
                    throw new Error('down');
                if (s === 'inbox' && c === 'lateEmail' && mail++ === 0)
                    return [];
                if (s === 'statement')
                    return [id];
                return booked ? [id, 'other_traveller'] : ['other_traveller'];
            })).verdict;
        const a = { request_id: 'r1', kind: 'book', payload: '{}', status: 'pending', attempts: 0, checks: 0 };
        for (let n = 0; n < 10 && a.status === 'pending'; n++)
            await execute(a, api, (x, p) => Object.assign(x, p));
        if (booked > 1)
            r.duplicates++;
        if (a.status === 'needs_human')
            r.toHuman++;
        if (a.status === 'confirmed' && !booked)
            r.wrongVerdicts++;
    }
    console.log(on ? 'with investigator   ' : 'without investigator', r);
}
