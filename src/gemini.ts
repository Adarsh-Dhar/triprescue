// Gemini only reads tickets and explains/ranks options. It never touches money.
import { GoogleGenAI } from '@google/genai';

export interface Trip {
  flight: { code: string; from: string; to: string; arrive: string };
  train: { code: string; from: string; to: string; depart: string; fare: number };
}

export interface TrainOption {
  code: string;
  depart: string;
  fare: number;
  soldOut?: boolean;
  reason?: string;
}

async function ask(prompt: string): Promise<any> {
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const r = await ai.models.generateContent({
    model: process.env.GEMINI_MODEL || 'gemini-3.8-flash',
    contents: prompt,
    config: { responseMimeType: 'application/json', abortSignal: AbortSignal.timeout(20000) },
  });
  return JSON.parse(r.text ?? '');
}

export async function rank(options: TrainOption[]): Promise<TrainOption[]> {
  try {
    const out = (await ask(`Rank these trains for a traveller who missed a connection. Return JSON [{"code":string,"reason":"under 15 words"}], best first. ${JSON.stringify(options)}`)) as { code: string; reason: string }[];
    const picked = out
      .map((o): TrainOption | undefined => {
        const t = options.find(x => x.code === o.code);
        return t ? { ...t, reason: o.reason } : undefined;
      })
      .filter((x): x is TrainOption => x !== undefined);
    if (picked.length) return picked;
  } catch (e) {
    console.error('Gemini rank failed:', e instanceof Error ? e.message : e);
  }
  return options.map(o => ({ ...o, reason: 'Sorted by departure (AI unavailable)' }));
}

export async function parse(text: string): Promise<Trip> {
  const t = (await ask(`Extract JSON {"flight":{"code","from","to","arrive"},"train":{"code","from","to","depart","fare":number}} from these tickets. Times as ISO 8601 with +05:30. Text:\n${text}`)) as Trip;
  if (!Date.parse(t.flight?.arrive) || !Date.parse(t.train?.depart) || !(t.train.fare >= 0))
    throw new Error('Could not read both tickets');
  return t;
}
