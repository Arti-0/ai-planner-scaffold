import { describe, expect, it } from "vitest";
import {
  SlidingWindowRateLimiter,
  checkRateLimit,
  type RateLimiter,
} from "../src/rate-limit";

function makeClock(start = 0) {
  let t = start;
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

describe("SlidingWindowRateLimiter", () => {
  it("allows requests within the window, blocks the one over", async () => {
    const clock = makeClock();
    const limiter = new SlidingWindowRateLimiter({
      maxRequests: 3,
      windowMs: 60_000,
      now: clock.now,
    });
    expect((await limiter.limit("u1")).success).toBe(true);
    expect((await limiter.limit("u1")).success).toBe(true);
    expect((await limiter.limit("u1")).success).toBe(true);
    const fourth = await limiter.limit("u1");
    expect(fourth.success).toBe(false);
    expect(fourth.remaining).toBe(0);
  });

  it("allows again once the window slides past old hits", async () => {
    const clock = makeClock();
    const limiter = new SlidingWindowRateLimiter({
      maxRequests: 2,
      windowMs: 60_000,
      now: clock.now,
    });
    await limiter.limit("u1");
    clock.advance(30_000);
    await limiter.limit("u1");
    expect((await limiter.limit("u1")).success).toBe(false);
    // First hit (t=0) leaves the window; one slot frees up.
    clock.advance(31_000);
    expect((await limiter.limit("u1")).success).toBe(true);
    // But the t=30s hit is still inside — the next one is blocked again.
    expect((await limiter.limit("u1")).success).toBe(false);
  });

  it("tracks keys independently", async () => {
    const limiter = new SlidingWindowRateLimiter({
      maxRequests: 1,
      windowMs: 60_000,
      now: () => 0,
    });
    expect((await limiter.limit("u1")).success).toBe(true);
    expect((await limiter.limit("u1")).success).toBe(false);
    expect((await limiter.limit("u2")).success).toBe(true);
  });

  it("rejects nonsensical configuration", () => {
    expect(
      () => new SlidingWindowRateLimiter({ maxRequests: 0, windowMs: 1000 }),
    ).toThrow(/maxRequests/);
    expect(
      () => new SlidingWindowRateLimiter({ maxRequests: 1, windowMs: 0 }),
    ).toThrow(/windowMs/);
  });
});

describe("checkRateLimit — fail-open semantics", () => {
  it("passes through the limiter's verdict when it works", async () => {
    const limiter = new SlidingWindowRateLimiter({
      maxRequests: 1,
      windowMs: 60_000,
      now: () => 0,
    });
    expect(await checkRateLimit(limiter, "u1", () => {})).toBe(true);
    expect(await checkRateLimit(limiter, "u1", () => {})).toBe(false);
  });

  it("FAILS OPEN when the backing store throws, and warns", async () => {
    const warnings: string[] = [];
    const broken: RateLimiter = {
      limit: () => Promise.reject(new Error("store unreachable")),
    };
    const allowed = await checkRateLimit(broken, "u1", (m) => warnings.push(m));
    expect(allowed).toBe(true);
    expect(warnings.join("\n")).toMatch(/fail-open/);
    expect(warnings.join("\n")).toMatch(/store unreachable/);
  });

  it("fails open when no limiter is configured, and warns", async () => {
    const warnings: string[] = [];
    expect(await checkRateLimit(null, "u1", (m) => warnings.push(m))).toBe(true);
    expect(await checkRateLimit(undefined, "u1", (m) => warnings.push(m))).toBe(
      true,
    );
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toMatch(/unthrottled/);
  });
});
