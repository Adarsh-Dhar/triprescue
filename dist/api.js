const P = process.env.PROVIDER_URL || 'http://127.0.0.1:4001';
export class ProviderError extends Error {
    rejected;
    constructor(message, rejected) {
        super(message);
        this.rejected = rejected;
    }
}
export const provider = async (path, body) => {
    const r = await fetch(P + path, {
        method: body ? 'POST' : 'GET',
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(5000),
    });
    const j = (await r.json());
    if (!r.ok)
        throw new ProviderError(j.error || 'Provider error', r.status === 409);
    return j;
};
