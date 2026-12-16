// Gemini only reads tickets and explains/ranks options. It never touches money.
import { GoogleGenAI } from '@google/genai';
async function ask(prompt) {
    const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
    const r = await ai.models.generateContent({
        model: process.env.GEMINI_MODEL || 'gemini-3.8-flash',
        contents: prompt,
        config: { responseMimeType: 'application/json', abortSignal: AbortSignal.timeout(20000) },
    });
    return JSON.parse(r.text ?? '');
}
export async function rank(options) {
    try {
        const out = (await ask(`Rank these trains for a traveller who missed a connection. Return JSON [{"code":string,"reason":"under 15 words"}], best first. ${JSON.stringify(options)}`));
        const picked = out
            .map((o) => {
            const t = options.find(x => x.code === o.code);
            return t ? { ...t, reason: o.reason } : undefined;
        })
            .filter((x) => x !== undefined);
        if (picked.length)
            return picked;
    }
    catch (e) {
        console.error('Gemini rank failed:', e instanceof Error ? e.message : e);
    }
    return options.map(o => ({ ...o, reason: 'Sorted by departure (AI unavailable)' }));
}
export async function parse(text) {
    const t = (await ask(`Extract JSON {"flight":{"code","from","to","arrive"},"train":{"code","from","to","depart","fare":number}} from these tickets. Times as ISO 8601 with +05:30. Text:\n${text}`));
    if (!Date.parse(t.flight?.arrive) || !Date.parse(t.train?.depart) || !(t.train.fare >= 0))
        throw new Error('Could not read both tickets');
    return t;
}
