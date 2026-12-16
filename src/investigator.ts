// Runs only when the outcome is unknown. AI reads messy messages; plain code decides.
export const SOURCES = ['listing', 'inbox', 'statement'] as const;
export type Source = (typeof SOURCES)[number];
export interface Expected { train: string; date: string; passenger: string; fare: number; since: string }
export interface Ticket { pnr: string; train: string; date: string; passenger: string; fare: number; boughtAt: string }
export type Read = (message: string) => Promise<Ticket | null>;

// Returns the fields that do NOT match. Empty means this message fits the pending booking.
export function mismatches(t: Ticket, text: string, e: Expected): string[] {
  const bad: string[] = [];
  if (!t.pnr || !text.includes(t.pnr)) bad.push('pnr'); // AI output must be present in the message
  if (String(t.train) !== e.train || !text.includes(e.train)) bad.push('train');
  if (t.date !== e.date) bad.push('date');
  if (String(t.passenger).trim().toUpperCase() !== e.passenger.toUpperCase()) bad.push('passenger');
  if (Number(t.fare) !== e.fare) bad.push('fare');
  if (!(Date.parse(t.boughtAt) >= Date.parse(e.since) - 60000)) bad.push('purchase time');
  return bad;
}

export async function investigate(
  id: string,
  expected: Expected,
  fetch: (s: Source) => Promise<string[]>,
  read: Read,
  choose: (left: Source[], trace: string[]) => Promise<Source> = async left => left[0]!,
): Promise<{ verdict: 'booked' | 'unsure'; trace: string[] }> {
  const trace: string[] = [];
  let left: Source[] = [...SOURCES];
  while (left.length) {
    const s = await choose(left, trace);
    left = left.filter(x => x !== s);
    try {
      const items = await fetch(s);
      let hit = false;
      if (s === 'inbox') {
        const pnrs = new Set<string>();
        let unreadable = false;
        for (const [i, text] of items.entries()) {
          let t = await read(text).catch(() => null);
          if (!t) t = await read(text).catch(() => null); // retry once: a missed message could hide a second ticket
          if (!t) { unreadable = true; trace.push(`message ${i + 1}: could not read`); continue; }
          const bad = mismatches(t, text, expected);
          trace.push(`message ${i + 1}: ${bad.length ? 'differs on ' + bad.join(', ') : 'all fields match, PNR ' + t.pnr}`);
          if (!bad.length) pnrs.add(t.pnr);
        }
        hit = pnrs.size === 1 && !unreadable; // an unread message may be another matching ticket
        if (pnrs.size > 1) trace.push('inbox: several matching tickets, cannot choose');
        if (unreadable && pnrs.size === 1) trace.push('inbox: a message could not be read, cannot be sure it is unique');
      } else {
        hit = items.includes(id);
        trace.push(`${s}: ${hit ? 'found this request ID' : 'no match'}`);
      }
      // A debit is not a ticket, so the statement never proves a booking.
      if (hit && s !== 'statement') return { verdict: 'booked', trace: [...trace, `verdict: booked (${s})`] };
    } catch {
      trace.push(`${s}: unavailable`);
    }
  }
  return { verdict: 'unsure', trace: [...trace, 'verdict: unsure, do not rebuy'] };
}
