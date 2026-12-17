// Plain-code second reader. If it cannot back up what the AI read, the answer is "unsure".
import type { Expected, Ticket } from './investigator.js';
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const md = (m: number, d: number) => `${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const yr = (y: string) => (y.length === 4 ? y : `20${y}`);
const iso = (y: string, m: number, d: number) => `${yr(y)}-${md(m, d)}`;
const mon = `(${MONTHS.join('|')})[a-z]*`;

const ORD: Record<string, number> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
  eleventh: 11, twelfth: 12, thirteenth: 13, fourteenth: 14, fifteenth: 15, sixteenth: 16, seventeenth: 17, eighteenth: 18, nineteenth: 19,
  twentieth: 20, 'twenty-first': 21, 'twenty-second': 22, 'twenty-third': 23, 'twenty-fourth': 24, 'twenty-fifth': 25,
  'twenty-sixth': 26, 'twenty-seventh': 27, 'twenty-eighth': 28, 'twenty-ninth': 29, thirtieth: 30, 'thirty-first': 31,
};
const ord = `(${Object.keys(ORD).join('|')})`;

export function dates(text: string): string[] { // "YYYY-MM-DD" when a year is present, else "MM-DD"
  const out: string[] = [];
  for (const x of text.matchAll(/\b(20\d\d)-(\d\d)-(\d\d)/g)) out.push(`${x[1]}-${x[2]}-${x[3]}`);
  for (const x of text.matchAll(/\b(\d{1,2})[\/.-](\d{1,2})[\/.-](20\d\d|\d\d)\b/g)) out.push(iso(x[3]!, +x[2]!, +x[1]!));
  for (const x of text.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?[ -]?${mon}(?:[\\s,/-]*(20\\d\\d|\\d\\d))?`, 'gi')))
    out.push(x[3] ? iso(x[3], MONTHS.indexOf(x[2]!.toLowerCase()) + 1, +x[1]!) : md(MONTHS.indexOf(x[2]!.toLowerCase()) + 1, +x[1]!));
  for (const x of text.matchAll(new RegExp(`\\b${mon} (\\d{1,2})\\b(?:[\\s,/-]*(20\\d\\d|\\d\\d))?`, 'gi')))
    out.push(x[3] ? iso(x[3], MONTHS.indexOf(x[1]!.toLowerCase()) + 1, +x[2]!) : md(MONTHS.indexOf(x[1]!.toLowerCase()) + 1, +x[2]!));
  // Spelled-out dates: "tenth of January", "January tenth". Year optional, like the numeric forms.
  for (const x of text.matchAll(new RegExp(`\\b${ord}\\s+(?:of\\s+)?${mon}(?:[\\s,/-]*(20\\d\\d|\\d\\d))?`, 'gi')))
    out.push(x[3] ? iso(x[3], MONTHS.indexOf(x[2]!.toLowerCase()) + 1, ORD[x[1]!.toLowerCase()]!) : md(MONTHS.indexOf(x[2]!.toLowerCase()) + 1, ORD[x[1]!.toLowerCase()]!));
  for (const x of text.matchAll(new RegExp(`\\b${mon}\\s+${ord}(?:[\\s,/-]*(20\\d\\d|\\d\\d))?`, 'gi')))
    out.push(x[3] ? iso(x[3], MONTHS.indexOf(x[1]!.toLowerCase()) + 1, ORD[x[2]!.toLowerCase()]!) : md(MONTHS.indexOf(x[1]!.toLowerCase()) + 1, ORD[x[2]!.toLowerCase()]!));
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
  if (/not\s+(?:yet\s+|been\s+|be\s+|being\s+)?(confirmed|booked)|(?:could|can|is|was|did)n'?t\s+be\s+(confirmed|booked)|(confirm|book)\s+nahi|still (waitlisted|wl|rac|pending)/i.test(text)) return 'waitlisted';
  if (/कन्फर्म\s*नहीं|नहीं\s*कन्फर्म/i.test(text)) return 'waitlisted';
  // A waitlist/RAC that upgraded to CNF is confirmed; "WL confirmed" alone is not.
  if (/\b(?:wl|wait[ -]?list|rac)\b[^.\n]{0,60}(?:\bcnf\b|upgrad)/i.test(text)) return 'confirmed';
  if (/\bWL\b|WL ?\d|wait[ -]?list|\bRAC\b|failed|pending/i.test(text)) return 'waitlisted';
  if (/not a ticket|notification only|not a confirmation/i.test(text)) return 'unknown';
  return /\bCNF\b|confirm|booked|book ho|कन्फर्म/i.test(text) ? 'confirmed' : 'unknown';
}

// Name tokens in either order ("TRAVELLER/TEST") or with extra passengers still contain the expected name.
const nameToks = (s: string) => s.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);

export function disagreements(t: Ticket, text: string, e: Expected): string[] {
  const bad: string[] = [];
  const found = dates(text);
  if (t.status !== status(text)) bad.push('status');
  if (t.date && !found.includes(t.date) && !found.includes(t.date.slice(5))) bad.push('date');
  if (t.status === 'confirmed') {
    const textToks = new Set(nameToks(text));
    if (!e.passengers.every(n => nameToks(n).every(x => textToks.has(x)))) bad.push('passenger');
    // A per-head fare may appear only as a "Total Rs X" for several passengers: X / fare must be a small whole number.
    const flat = text.replace(/,/g, '');
    let fareOk = new RegExp(`(?<!\\d)${e.fare}(?!\\d)`).test(flat);
    if (!fareOk) {
      const total = /total\s*(?:rs\.?|₹|inr)?\s*([\d,]+)/i.exec(text)?.[1];
      const n = total ? Number(total.replace(/,/g, '')) / e.fare : 0;
      fareOk = Number.isInteger(n) && n >= 2 && n <= 9;
    }
    if (!fareOk) bad.push('fare');
    const bought = boughtOn(text);
    if (bought && t.boughtAt && bought !== t.boughtAt.slice(0, 10)) bad.push('purchase date');
  }
  return bad;
}
