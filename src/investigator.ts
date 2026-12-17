import { disagreements } from './crosscheck.js';
// Runs only when the outcome is unknown. AI reads messy messages; plain code decides.
export const SOURCES = ['listing', 'inbox', 'statement'] as const;
export type Source = (typeof SOURCES)[number];
export interface Expected { train: string; date: string; passengers: string[]; fare: number; since: string }
export interface Ticket { pnr: string; train: string; date: string; passengers: string[]; fare: number; boughtAt: string; status: 'confirmed' | 'waitlisted' | 'cancelled' | 'unknown' }
export interface Message { sender: string; receivedAt: string; text: string }
// Sender names can be faked too. This only raises the bar.
const TRUSTED = new Set(['IRCTC-mock']);
export type Read = (message: string) => Promise<Ticket | null>;

// PNRs may be written with spaces or dashes ("841-2345678"); compare on digits only.
const hasPnr = (text: string, pnr: string) => text.includes(pnr) || text.replace(/\D/g, '').includes(pnr);
// Compare name tokens, not strings: Gemini varies on "A & B", "B/A" and casing.
const names = (l: string[] | undefined) => (l ?? []).join(' ').toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean).sort().join('|');

// Returns the fields that do NOT match. Empty means this message fits the pending booking.
export function mismatches(t: Ticket, text: string, e: Expected): string[] {
  const bad: string[] = [];
  if (!/^\d{10}$/.test(t.pnr) || !hasPnr(text, t.pnr)) bad.push('pnr'); // AI output must be a full PNR present in the message
  if (String(t.train) !== e.train || !text.includes(e.train)) bad.push('train');
  if (t.date !== e.date) bad.push('date');
  if (names(t.passengers) !== names(e.passengers)) bad.push('passenger'); // same people, no more, no fewer
  if (Number(t.fare) !== e.fare) bad.push('fare');
  // Purchase on the attempt day counts even without a time; older days never do.
  const bought = t.boughtAt;
  const fresh = bought && (/^\d{4}-\d{2}-\d{2}/.test(bought)
    ? bought.slice(0, 10) >= e.since.slice(0, 10)
    : Date.parse(bought) >= Date.parse(e.since) - 60000);
  if (!fresh) bad.push('purchase time');
  if (t.status !== 'confirmed') bad.push('status');
  return bad;
}

export async function investigate(
  id: string,
  expected: Expected,
  fetch: (s: Source) => Promise<(string | Message)[]>,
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
        const all = items as Message[];
        for (const m of all.filter(m => !TRUSTED.has(m.sender))) trace.push(`hint only: unverified message from ${m.sender}`);
        const mail = all.filter(m => TRUSTED.has(m.sender)).sort((x, y) => Date.parse(x.receivedAt) - Date.parse(y.receivedAt));
        const matched = new Set<string>();
        const tickets: [string, Ticket][] = [];
        let unreadable = false;
        for (const [i, { text }] of mail.entries()) {
          let t = await read(text).catch(() => null);
          if (!t) t = await read(text).catch(() => null);
          if (!t) { unreadable = true; trace.push(`message ${i + 1}: could not read`); continue; }
          tickets.push([text, t]);
          const doubts = disagreements(t, text, expected);
          if (doubts.length) { unreadable = true; trace.push(`message ${i + 1}: code cannot back up ${doubts.join(', ')}`); continue; }
          const bad = mismatches(t, text, expected).filter(x => x !== 'status');
          trace.push(`message ${i + 1} (${t.status}): ${bad.length ? 'differs on ' + bad.join(', ') : 'details match, PNR ' + t.pnr}`);
          if (!bad.length) matched.add(t.pnr);
        }
        // Status comes from the newest message about that PNR, by received time.
        const live = [...matched].filter(p => tickets.filter(([text]) => hasPnr(text, p)).at(-1)?.[1].status === 'confirmed');
        // Any 10-digit number may be a second PNR, unless it is clearly labelled as a phone number.
        const seen = new Set(mail.filter(m => m.text.includes(expected.train)).flatMap(m =>
          [...m.text.matchAll(/\b\d(?:[\d-]?\d){9}\b/g)].filter(x =>
            !/(help(line)?|call|phone|mobile|mob|contact|ph|\+91)\W{0,4}$/i.test(m.text.slice(0, x.index)))
            .map(x => x[0].replace(/\D/g, ''))));
        if (matched.size && !live.length) trace.push('inbox: latest status is not confirmed');
        if (seen.size > 1) trace.push('inbox: more than one PNR for this train');
        hit = live.length === 1 && seen.size <= 1 && !unreadable;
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
