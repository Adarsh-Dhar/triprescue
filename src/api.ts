const P = process.env.PROVIDER_URL || 'http://127.0.0.1:4001';

export class ProviderError extends Error {
  rejected: boolean;
  constructor(message: string, rejected: boolean) {
    super(message);
    this.rejected = rejected;
  }
}

// The chaos tester replaces the transport to call the provider in-process.
export const net: { fetch: typeof fetch } = { fetch: (...a) => fetch(...a) };
export const provider = async <T = unknown>(path: string, body?: unknown): Promise<T> => {
  const r = await net.fetch(P + path, {
    method: body ? 'POST' : 'GET',
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  const j = (await r.json()) as { error?: string };
  if (!r.ok) throw new ProviderError(j.error || 'Provider error', r.status === 409);
  return j as T;
};
