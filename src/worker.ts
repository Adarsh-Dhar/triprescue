import { investigate } from './investigator.js';
import { chooseSource, readTicket } from './gemini.js';
import { db, get, set, actions, add, type ActionRow } from './db.js';
import { execute } from './recovery.js';
import { provider } from './api.js';

const api = {
  investigate: async (id: string) => {
    const p = JSON.parse(actions().find(a => a.request_id === id)?.payload ?? '{}');
    const expected = { train: String(p.code).split(' ')[0]!, date: p.date, passenger: p.passenger, fare: p.fare, since: p.approvedAt };
    const r = await investigate(id, expected, s => provider<string[]>(`/evidence?source=${s}&id=${id}`), readTicket, chooseSource);
    const key = id.split('_')[0] + ':trace';
    set(key, [...get<string[]>(key, []), ...r.trace].slice(-12));
    return r.verdict;
  },
  lookup: async (id: string) => (await provider<{ found: unknown }>(`/lookup?id=${id}`)).found,
  call: async (kind: string, payload: string, id: string) => {
    const r = await provider<{ crash?: boolean }>('/act', { kind, payload: JSON.parse(payload), id });
    if (r.crash) process.exit(1); // injected crash: booked, but ledger not yet updated
  },
};

const save = (a: ActionRow, patch: Record<string, string | number>) => {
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

// Wait longer between checks so a late email can arrive.
const waitUntil = new Map<string, number>();
while (true) {
  for (const a of actions().filter(a => a.status === 'pending'))
  {
    if (Date.now() < (waitUntil.get(a.id) ?? 0)) continue;
    const before = a.checks;
    await execute(a, api, save).catch(e => console.error(e));
    if (a.checks > before) waitUntil.set(a.id, Date.now() + 15000 * a.checks);
  }
  await new Promise(r => setTimeout(r, 2500));
}
