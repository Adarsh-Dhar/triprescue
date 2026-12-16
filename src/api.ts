const P = process.env.PROVIDER_URL || 'http://127.0.0.1:4001';

export class ProviderError extends Error {
  rejected: boolean;
  constructor(message: string, rejected: boolean) {
    super(message);
    this.rejected = rejected;
  }
}

export const provider = async <T = unknown>(path: string, body?: unknown): Promise<T> => {
  const r = await fetch(P + path, {
    method: body ? 'POST' : 'GET',
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  const j = (await r.json()) as { error?: string };
  if (!r.ok) throw new ProviderError(j.error || 'Provider error', r.status === 409);
  return j as T;
};
