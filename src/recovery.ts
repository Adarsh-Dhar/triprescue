// The reusable core. Rule: after any attempt, look up before calling again.
export interface ActionLike {
  request_id: string;
  kind: string;
  payload: string;
  status: string;
  attempts: number;
  checks: number;
  note?: string;
}

export interface RecoveryApi {
  lookup(id: string): Promise<unknown>;
  call(kind: string, payload: string, id: string): Promise<void>;
  askHuman?(payload: string): boolean | undefined;
  debited?(id: string): Promise<boolean>;
  investigate?(id: string): Promise<'booked' | 'unsure'>;
}

export type SaveFn<A extends ActionLike = ActionLike> = (a: A, patch: Record<string, string | number>) => void;

export async function execute<A extends ActionLike>(a: A, api: RecoveryApi, save: SaveFn<A>): Promise<void> {
  if (a.attempts > 0) {
    let found: unknown;
    try {
      found = await api.lookup(a.request_id);
    } catch {
      if ((await api.investigate?.(a.request_id).catch(() => 'unsure')) === 'booked')
        return save(a, { status: 'confirmed', note: 'Proven by investigator, not repeated' });
      a.checks++;
      return save(a, { checks: a.checks, status: (api.askHuman?.(a.payload) ?? a.checks >= 3) ? 'needs_human' : 'pending', note: 'Cannot verify with provider' });
    }
    if (found) return save(a, { status: 'confirmed', note: 'Verified by lookup, not repeated' });
    if (a.attempts >= 3) return save(a, { status: 'needs_human', note: 'Still not found after 3 attempts' });
  }
  // CONFUSED: "not found" right after a timeout may mean "still processing". This is only safe
  // if the real provider also dedupes on request_id. Check that for any real API.
  // Money already taken for this request: calling again could charge twice. Unknown counts as taken.
  if (a.attempts > 0 && (await api.debited?.(a.request_id).catch(() => true)))
    return save(a, { status: 'needs_human', note: 'Money may be taken but no booking found, not retrying' });
  a.attempts++;
  save(a, { attempts: a.attempts, note: 'Calling provider' }); // written BEFORE the call
  try {
    await api.call(a.kind, a.payload, a.request_id);
  } catch (e) {
    return save(a, (e as { rejected?: boolean }).rejected
      ? { status: 'failed', note: (e as Error).message }
      : { note: 'No response, will verify' });
  }
  return save(a, { status: 'confirmed', note: 'Provider confirmed' });
}
