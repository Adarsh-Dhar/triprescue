// Plain-code second reader. If it cannot back up what the AI read, the answer is "unsure".
import type { Expected, Ticket } from './investigator.js';
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const md = (m: number, d: number) => `${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const yr = (y: string) => (y.length === 4 ? y : `20${y}`);
const iso = (y: string, m: number, d: number) => `${yr(y)}-${md(m, d)}`;
const mon = `(${MONTHS.join('|')})[a-z]*`;

export function dates(text: string): string[] { // "YYYY-MM-DD" when a year is present, else "MM-DD"
  const out: string[] = [];
  for (const x of text.matchAll(/\b(20\d\d)-(\d\d)-(\d\d)/g)) out.push(`${x[1]}-${x[2]}-${x[3]}`);
  for (const x of text.matchAll(/\b(\d{1,2})[\/.-](\d{1,2})[\/.-](20\d\d|\d\d)\b/g)) out.push(iso(x[3]!, +x[2]!, +x[1]!));
  for (const x of text.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?[ -]?${mon}(?:[\\s,/-]*(20\\d\\d|\\d\\d))?`, 'gi')))
    out.push(x[3] ? iso(x[3], MONTHS.indexOf(x[2]!.toLowerCase()) + 1, +x[1]!) : md(MONTHS.indexOf(x[2]!.toLowerCase()) + 1, +x[1]!));
  for (const x of text.matchAll(new RegExp(`\\b${mon} (\\d{1,2})\\b(?:[\\s,/-]*(20\\d\\d|\\d\\d))?`, 'gi')))
    out.push(x[3] ? iso(x[3], MONTHS.indexOf(x[1]!.toLowerCase()) + 1, +x[2]!) : md(MONTHS.indexOf(x[1]!.toLowerCase()) + 1, +x[2]!));
  return out;
}

// The journey date written next to "booked", if any. A purchase stamp must match boughtAt.
export function boughtOn(text: string): string | null {
  let m = text.match(/\bbook(?:ed|ing)?\s+(?:on\s+)?(\d{1,2})[\/.-](\d{1,2})[\/.-](20\d\d|\d\d)/i);
  if (m) return iso(m[3]!, +m[2]!, +m[1]!);
  m = text.match(new RegExp(`\\bbook(?:ed|ing)?\\s+(?:on\\s+)?(\\d{1,2})(?:st|nd|rd|th)?[ -]?${mon}(?:[\\s,/-]*(20\\d\\d|\\d\\d))?`, 'i'));
  if (m?.[3]) return iso(m[3], MONTHS.indexOf(m[2]!.toLowerCase()) + 1, +m[1]!);
  return null;
}

export function status(text: string): Ticket['status'] {
  text = text.replace(/\bbooked (on )?\d[\d\/.-]*/gi, ''); // a purchase stamp is not a status
  if (/cancel(?!lation insurance)|canx|refund (initiated|processed)/i.test(text)) return 'cancelled';
  if (/not (yet )?(been )?(confirmed|booked)|(confirm|book) nahi|still (waitlisted|wl|rac|pending)/i.test(text)) return 'waitlisted';
  // A waitlist/RAC that upgraded to CNF is confirmed; "WL confirmed" alone is not.
  if (/\b(?:wl|wait[ -]?list|rac)\b[^.\n]{0,60}(?:\bcnf\b|upgrad)/i.test(text)) return 'confirmed';
  if (/\bWL\b|WL ?\d|wait[ -]?list|\bRAC\b|failed|pending/i.test(text)) return 'waitlisted';
  if (/not a ticket|notification only|not a confirmation/i.test(text)) return 'unknown';
  return /\bCNF\b|confirm|booked|book ho/i.test(text) ? 'confirmed' : 'unknown';
}

export function disagreements(t: Ticket, text: string, e: Expected): string[] {
  const bad: string[] = [];
  const found = dates(text);
  if (t.status !== status(text)) bad.push('status');
  if (t.date && !found.includes(t.date) && !found.includes(t.date.slice(5))) bad.push('date');
  if (t.status === 'confirmed') {
    if (!text.toUpperCase().includes(e.passenger.toUpperCase())) bad.push('passenger');
    if (!new RegExp(`(?<!\\d)${e.fare}(?!\\d)`).test(text.replace(/,/g, ''))) bad.push('fare');
    const bought = boughtOn(text);
    if (bought && t.boughtAt && bought !== t.boughtAt.slice(0, 10)) bad.push('purchase date');
  }
  return bad;
}
