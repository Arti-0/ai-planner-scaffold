/**
 * Rate limiting — a tiny interface plus an in-memory sliding-window
 * implementation, and one deliberate policy: the limiter FAILS OPEN.
 *
 * The limiter here guards LLM spend, it does not guard security. If the
 * backing store is unconfigured or briefly down, the right failure mode is
 * "agent keeps working, unthrottled, with a warning" — not "product is down
 * because the throttle is". Anything where fail-open would be dangerous
 * (authz, billing) must not be implemented as a RateLimiter.
 *
 * Swap `SlidingWindowRateLimiter` for a Redis/Durable-Object-backed
 * implementation in multi-instance deployments; `checkRateLimit` keeps the
 * fail-open semantics regardless of the backing store.
 */

export interface RateLimitResult {
  success: boolean;
  /** Requests left in the current window (informational). */
  remaining: number;
}

export interface RateLimiter {
  /** May throw (network, store down) — callers go through checkRateLimit. */
  limit(key: string): Promise<RateLimitResult>;
}

export interface SlidingWindowOptions {
  /** Max requests per key per window. */
  maxRequests: number;
  windowMs: number;
  /** Injectable clock for tests. */
  now?: () => number;
}

/**
 * In-memory sliding window: per key, keep the timestamps still inside the
 * window; a request passes while fewer than maxRequests remain. Per-process
 * only — enough for a single instance or local development.
 */
export class SlidingWindowRateLimiter implements RateLimiter {
  private readonly hits = new Map<string, number[]>();
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly now: () => number;

  constructor(options: SlidingWindowOptions) {
    if (!Number.isInteger(options.maxRequests) || options.maxRequests < 1)
      throw new Error("rate-limit: maxRequests must be a positive integer");
    if (options.windowMs <= 0)
      throw new Error("rate-limit: windowMs must be positive");
    this.maxRequests = options.maxRequests;
    this.windowMs = options.windowMs;
    this.now = options.now ?? Date.now;
  }

  limit(key: string): Promise<RateLimitResult> {
    const t = this.now();
    const cutoff = t - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((ts) => ts > cutoff);
    const success = recent.length < this.maxRequests;
    if (success) recent.push(t);
    this.hits.set(key, recent);
    return Promise.resolve({
      success,
      remaining: Math.max(0, this.maxRequests - recent.length),
    });
  }
}

/**
 * The fail-open chokepoint. Returns false ONLY on a positive "over the
 * limit" verdict; an absent limiter or a throwing store logs a warning and
 * lets the request through.
 */
export async function checkRateLimit(
  limiter: RateLimiter | null | undefined,
  key: string,
  warn: (message: string) => void = console.warn,
): Promise<boolean> {
  if (!limiter) {
    warn("[rate-limit] no limiter configured — requests are unthrottled");
    return true;
  }
  try {
    const { success } = await limiter.limit(key);
    return success;
  } catch (err) {
    warn(`[rate-limit] limiter failed (fail-open): ${String(err)}`);
    return true;
  }
}
