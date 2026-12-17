// Plain code: what to do, by when, and what you lose. No AI.
import { flightDelayRights } from './rules.js';
export function actionCard(i) {
    if (!i.risk)
        return null;
    const last = i.options.map(o => o.depart).sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1) ?? null;
    return {
        do: last ? 'Approve a replacement train' : 'No suitable train found. Ask station staff or find another way',
        by: last, // departure of the last listed train
        lose: i.fare - i.quote.amount,
        recover: i.quote.amount,
        why: i.quote.note ?? i.quote.label,
        rights: flightDelayRights({ expectedDelayMin: i.delay }).map(r => r.label),
    };
}
