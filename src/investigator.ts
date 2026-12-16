// Runs only when the outcome is unknown. AI picks the order; plain code decides the verdict.
export const SOURCES = ['listing', 'inbox', 'statement'] as const;
export type Source = (typeof SOURCES)[number];
export async function investigate(
  id: string,
  fetch: (s: Source) => Promise<string[]>,
  choose: (left: Source[], trace: string[]) => Promise<Source> = async left => left[0]!,
): Promise<{ verdict: 'booked' | 'unsure'; trace: string[] }> {
  const trace: string[] = [];
  let left: Source[] = [...SOURCES];
  while (left.length) {
    const s = await choose(left, trace);
    left = left.filter(x => x !== s);
    try {
      const hit = (await fetch(s)).includes(id); // exact request ID only, never "looks similar"
      trace.push(`${s}: ${hit ? 'found this request ID' : 'no match'}`);
      // A debit is not a ticket. Only a booking record or confirmation proves it.
      if (hit && s !== 'statement') return { verdict: 'booked', trace: [...trace, 'verdict: booked'] };
    } catch {
      trace.push(`${s}: unavailable`);
    }
  }
  // Absence is never proof, so there is no "not booked" verdict and no retry from here.
  return { verdict: 'unsure', trace: [...trace, 'verdict: unsure, do not rebuy'] };
}
