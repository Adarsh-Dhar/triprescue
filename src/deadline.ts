// Checks speed up near departure. A human is asked with 60 minutes left.
export function plan(departs: string, now = Date.now()) {
  const left = (Date.parse(departs) - now) / 60000;
  return { left, askHuman: left <= 60, waitMs: Math.min(300, Math.max(15, (left - 60) * 10)) * 1000 };
}
