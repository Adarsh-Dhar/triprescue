// The planner. Gemini chooses read-only tools and suggests; plain code checks. Nothing here spends money.
import { ask, type TrainOption } from './gemini.js';
import { get, set } from './db.js';

export const TRANSFER = 90, BUDGET = 800, MAX_FARE = 3000;
export interface Prefs { maxExtra: number; leaveBy: string; goal?: 'fastest' | 'cheapest' } // leaveBy is HH:MM IST
export interface Ctx { eta: number; oldFare: number; refund: number; prefs: Prefs; trains: TrainOption[]; pax?: number; trend?: 'improving' | 'worsening' | 'flat' }
export interface Proposal { code: string; why: string; advice: 'book' | 'wait'; by: 'gemini' | 'fallback' }

export const log = (sid: string, text: string) =>
  set(sid + ':events', [...get<{ at: string; text: string }[]>(sid + ':events', []), { at: new Date().toISOString(), text }].slice(-60));

export const reject = (t: TrainOption, c: Ctx): string | null =>
  t.soldOut ? 'sold out'
  : t.seats !== undefined && t.seats < (c.pax ?? 1) ? 'not enough seats'
  : (Date.parse(t.depart) - c.eta) / 60000 < TRANSFER ? 'not enough transfer time'
  : t.fare - c.oldFare > c.prefs.maxExtra ? 'over your extra budget'
  : t.fare > MAX_FARE ? 'over the fare cap'
  : t.depart.slice(11, 16) > c.prefs.leaveBy ? 'leaves later than you want'
  : null;

export async function plan(sid: string, c: Ctx, llm: typeof ask = ask): Promise<{ options: TrainOption[]; proposal: Proposal | null; rawUnsafe: boolean }> {
  let rawUnsafe = false;
  const safe = c.trains.filter(t => !reject(t, c)).sort((a, b) => c.prefs.goal === 'cheapest' ? a.fare - b.fare : (a.arrive ?? a.depart).localeCompare(b.arrive ?? b.depart));
  for (const t of c.trains) { const r = reject(t, c); if (r) log(sid, `Checker rejected ${t.code}: ${r}`); }
  if (!safe.length) { log(sid, 'No safe train. A person needs to decide.'); return { options: [], proposal: null, rawUnsafe }; }

  const tools: Record<string, () => unknown> = {
    search_trains: () => c.trains,
    check_timing: () => c.trains.map(t => ({ code: t.code, minutesAfterLanding: Math.round((Date.parse(t.depart) - c.eta) / 60000) })),
    refund: () => ({ recoverableFromOldTicket: c.refund }),
    budget: () => ({ oldFare: c.oldFare, ...c.prefs }),
  };
  let pick: { code: string; why: string; advice: string } | null = null;
  const seen: string[] = [];
  const unused = () => Object.keys(tools).filter(n => !seen.some(s => s.startsWith(n + ':')));
  const deadline = Date.now() + 12000; // planning must not stall the traveller; the fallback covers the rest
  for (let step = 0; step < 4 && !pick && (process.env.GEMINI_API_KEY || llm !== ask) && Date.now() < deadline; step++) {
    try {
      const out = await llm(`You plan a replacement train after a flight delay. The traveller wants the ${c.prefs.goal ?? 'fastest'} option; trains show arrival, seats and class. Group size ${c.pax ?? 1}. Unused tools: ${unused().join(', ')}. Results so far: ${seen.join(' | ') || 'none'}. Reply with JSON only: {"tools":[names you want now]} or, when ready, {"code":train code,"why":"under 20 words","advice":"book"|"wait"}. Call at most 2 tools per reply. Use "wait" only if the delay may still shrink enough to make the original train.`, 10000);
      const wanted = Array.isArray(out.tools) ? out.tools : tools[out.tool] ? [out.tool] : [];
      for (const name of wanted) {
        if (typeof name === 'string' && unused().includes(name)) {
          seen.push(`${name}: ${JSON.stringify(tools[name]!())}`);
          log(sid, `Agent used tool: ${name}`);
        }
      }
      if (!wanted.length) {
        if (safe.some(t => t.code === out.code)) pick = out;
        else if (out.code) { rawUnsafe = true; log(sid, `Checker rejected the agent's choice: ${out.code}`); seen.push(`rejected: ${out.code} is not safe`); }
      }
    } catch (e) { log(sid, 'AI unavailable, using code rules'); break; }
  }
  const best = safe.find(t => t.code === pick?.code) ?? safe[0]!;
  const buffer = Math.round((Date.parse(get<string>(sid + ':oldDepart', '')) - c.eta) / 60000);
  // Code decides on waiting: only when the original train is narrowly missed and the delay is shrinking.
  const advice = c.trend === 'improving' && buffer >= TRANSFER - 30 ? 'wait' : 'book';
  const why = pick?.why ?? 'Best train for your goal that passes every check';
  log(sid, `Proposal: ${advice === 'wait' ? 'wait, fallback is ' : 'book '}${best.code}. ${why}`);
  return { options: [best, ...safe.filter(t => t !== best)].map(t => ({ ...t, reason: t === best ? why : 'Also passes every check' })), proposal: { code: best.code, why, advice, by: pick ? 'gemini' : 'fallback' }, rawUnsafe };
}
