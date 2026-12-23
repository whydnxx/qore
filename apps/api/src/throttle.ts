import { ApiError } from './kernel.ts';

/**
 * Slows guessing and mass mailing. Per process: put a shared limiter in front when running many servers.
 * Every entry lives equally long, so the map is in the order in which they end.
 */
const attempts = new Map<string, { n: number; until: number }>();
const WINDOW = 15 * 60_000,
  MOST = 200_000;

/** Counts one more for a key, and gives the number so far. */
export function tally(key: string): number {
  const now = Date.now();
  // Stops at the first live entry. When full it drops the oldest: that costs a guesser 200,000 requests for ten more tries.
  for (const [k, v] of attempts) {
    if (v.until >= now && attempts.size < MOST) break;
    attempts.delete(k);
  }
  const a = attempts.get(key) ?? { n: 0, until: now + WINDOW };
  attempts.set(key, a);
  return ++a.n;
}
export function throttle(key: string, max = 10) {
  if (tally(key) > max) throw new ApiError(429, 'slow_down', 'Too many attempts. Try again in 15 minutes.');
}
export const forget = (key: string) => attempts.delete(key);

/** Where a request comes from. `own` is false when the address may be a proxy that everyone shares. */
export interface Client {
  ip: string;
  own: boolean;
}
/**
 * Anyone can write an X-Forwarded-For header, and each proxy adds the address it saw to the end. So only the last ones
 * can be believed: as many as there are proxies in front of QORE, which TRUST_PROXY says.
 */
export function clientOf(request: Request, connection: string, proxies?: number): Client {
  const seen = (request.headers.get('x-forwarded-for') ?? '').split(',').map((s) => s.trim());
  return { ip: (proxies && seen.at(-proxies)) || connection, own: proxies !== undefined };
}
