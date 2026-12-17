import { readTicket } from './gemini.js';
import { disagreements } from './crosscheck.js';
process.loadEnvFile();
const text = process.argv[2] ?? '';
const e = { train: '12916', date: '2027-01-10', passenger: 'TEST TRAVELLER', fare: 900, since: '2026-12-20T10:00:00Z' };
const t = await readTicket(text);
console.log(t, { doubts: disagreements(t, text, e) });
