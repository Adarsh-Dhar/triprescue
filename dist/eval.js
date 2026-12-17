// Usage: npm run eval -- --runs=3   (real Gemini, default file evals/messages.json)
//        npm run eval -- --file=evals/heldout.json   (score a held-out set once, before fixing)
//        npm run eval -- --worst-case   (AI stand-in that always claims a perfect ticket)
import { existsSync, readFileSync } from 'node:fs';
import { investigate } from './investigator.js';
import { readTicket } from './gemini.js';
if (existsSync('.env'))
    process.loadEnvFile();
const e = { train: '12916', date: '2027-01-10', passengers: ['TEST TRAVELLER'], fare: 900, since: '2026-12-20T10:00:00Z' };
const file = process.argv.find(a => a.startsWith('--file='))?.slice(7) ?? 'evals/messages.json';
const set = JSON.parse(readFileSync(file, 'utf8'));
const fill = { p: 'PNR 8412345678', t: '12916', w: 'TEST TRAVELLER', f: 'Rs 900', b: 'booked 20-12-2026 15:35 IST' };
const worst = process.argv.includes('--worst-case');
if (!worst && !process.env.GEMINI_API_KEY)
    throw new Error('Set GEMINI_API_KEY or use --worst-case');
const lie = async () => ({ ...e, pnr: '8412345678', boughtAt: '2026-12-20T10:05:00Z', status: 'confirmed' });
const runs = Number(process.argv.find(a => a.startsWith('--runs='))?.slice(7)) || 1;
for (let run = 1; run <= (worst ? 1 : runs); run++) {
    const falseBooked = [], missed = [];
    let errors = 0;
    for (const [name, want, raw] of set) {
        const text = raw.replace(/\{(\w)\}/g, (_, k) => fill[k]);
        const read = worst ? lie : async (m) => {
            await new Promise(r => setTimeout(r, Number(process.env.EVAL_DELAY_MS || 1000))); // rate limits
            try {
                return await readTicket(m);
            }
            catch (err) {
                errors++;
                console.error(err instanceof Error ? err.message : err);
                throw err;
            }
        };
        const r = await investigate('req', e, async (s) => {
            if (s === 'listing')
                throw new Error('down');
            return s === 'inbox' ? [{ sender: 'IRCTC-mock', receivedAt: e.since, text }] : [];
        }, read);
        if (r.verdict === 'booked' && want === 'unsure')
            falseBooked.push(name);
        if (r.verdict === 'unsure' && want === 'booked')
            missed.push(name);
    }
    console.log(`run ${run}:`, { messages: set.length, falseBooked, missed, apiErrors: errors });
    if (falseBooked.length)
        process.exitCode = 1;
}
