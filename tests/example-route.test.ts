/**
 * The example route's guardrails fire BEFORE any model call, so they are
 * testable without an LLM: auth → rate limit → model credential.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { POST } from "../examples/next-route";

function request(token?: string): Request {
  return new Request("http://localhost/api/agent/run", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ messages: [] }),
  });
}

describe("example route guardrail order (no LLM calls)", () => {
  beforeEach(() => {
    delete process.env.AI_GATEWAY_API_KEY;
  });

  it("401 when the caller is not authenticated", async () => {
    const res = await POST(request());
    expect(res.status).toBe(401);
  });

  it("503 (not a crash) when no model credential is configured", async () => {
    const res = await POST(request("caller-cred"));
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/not configured/);
  });

  it("429 once the caller exhausts the window (10/min in the example)", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      statuses.push((await POST(request("caller-flood"))).status);
    }
    // First 10 turns pass the limiter (then stop at the 503 credential
    // guard); the 11th is throttled before reaching it.
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(503));
    expect(statuses[10]).toBe(429);
  });
});
