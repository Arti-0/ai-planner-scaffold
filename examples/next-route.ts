/**
 * Example route handler: the full planner-not-enforcer wiring in one file.
 *
 * Plain `(Request) => Response` — drop it into a Next.js route, a Bun/Node
 * fetch server, or any framework that speaks web standards. Nothing here
 * imports a framework.
 *
 * The guardrail order is the architecture:
 *
 *   caller auth  →  rate limit (fail-open)  →  model credential check
 *   →  LLM plans via ONE tool whose schema only admits dispatchable ids
 *   →  server re-validates + estimates cost  →  hard cost cap
 *   →  dispatch under the CALLER's token (never god-mode)
 *
 * The LLM can talk, and it can propose. It cannot price, cannot exceed the
 * cap, and cannot name a capability the registry does not currently dispatch.
 */
import {
  convertToModelMessages,
  stepCountIs,
  streamText,
  tool,
  type UIMessage,
} from "ai";
import type { SpanProcessor } from "@opentelemetry/sdk-trace-node";
import {
  DISPATCHABLE_IDS,
  requireCapability,
  proposePlanInputSchema,
  validatePlan,
  estimatePlan,
  assertWithinCostCap,
  CostCapExceededError,
  PlanValidationError,
  SlidingWindowRateLimiter,
  checkRateLimit,
  createTelemetry,
  type Plan,
  type CostEstimate,
} from "../src/index";

/** Resolved via your model gateway; no vendor id hardcoded in the example. */
const PLANNER_MODEL = process.env.PLANNER_MODEL ?? "example/planner-model";

/** Hard server-side ceiling on a single plan's estimated cost. */
const MAX_PLAN_CREDITS = 50;

/** LLM turns are the expensive resource — throttle per caller, fail open. */
const limiter = new SlidingWindowRateLimiter({
  maxRequests: 10,
  windowMs: 60_000,
});

/** Add your exporter's SpanProcessor(s) here (OTLP, vendor analytics, …). */
const spanProcessors: SpanProcessor[] = [];
const telemetry = createTelemetry({
  serviceName: "ai-planner-scaffold-example",
  spanProcessors,
});

/** Server-derived price line — the prompt states prices, the model repeats. */
function capabilityMenu(): string {
  return DISPATCHABLE_IDS.map((id) => {
    const cap = requireCapability(id);
    const price =
      cap.cost_rule.credits === 0
        ? "free"
        : `${cap.cost_rule.credits} credit(s) ${cap.cost_rule.unit === "per_result" ? "per result" : "per call"}`;
    return `- ${cap.id} ("${cap.label}", ${price}) — ${cap.description} Params: ${cap.params_hint}`;
  }).join("\n");
}

const SYSTEM_PROMPT = `You are a research planning assistant. You discuss what the user wants to find out, and when the request is concrete you propose an execution plan via the propose_plan tool. You plan; the server executes.

# Capabilities (your entire vocabulary)
${capabilityMenu()}

# Scope — hard rule
- You can ONLY plan over the capabilities listed above. Anything else — sending messages, browsing arbitrary URLs, running code, accessing accounts — is unavailable. If asked, say so in one sentence and offer the closest registered alternative.
- Never present a plan as providing data it does not provide.

# Execution rules
1. Call propose_plan once per confirmed request, with the smallest plan that answers it.
2. You NEVER compute or invent prices. The server returns the estimate; relay it verbatim.
3. If the server rejects a plan (validation, cost cap), explain the reason and propose a smaller plan.
4. Be concise.`;

/**
 * Stub dispatcher — the scaffold ends where your execution layer begins.
 * The contract that matters: it runs under the CALLER's token, and the
 * executing layer re-checks ownership and re-validates the plan; this route
 * holds no god-mode credential it could leak to the model.
 */
async function dispatchPlan(
  plan: Plan,
  estimate: CostEstimate,
  callerToken: string,
): Promise<{ jobId: string }> {
  void plan;
  void estimate;
  void callerToken;
  return { jobId: crypto.randomUUID() };
}

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export async function POST(req: Request): Promise<Response> {
  // 1. The caller must be someone. Everything downstream acts as them.
  const authHeader = req.headers.get("authorization") ?? "";
  const callerToken = authHeader.startsWith("Bearer ")
    ? authHeader.slice("Bearer ".length)
    : "";
  if (!callerToken) {
    return json(401, { error: "Not authenticated." });
  }
  // In production, key by the verified user id, not the raw token.
  if (!(await checkRateLimit(limiter, callerToken))) {
    return json(429, { error: "Too many requests. Retry in a minute." });
  }
  // 2. No model credential → honest 503, not a hang or a stack trace.
  if (!process.env.AI_GATEWAY_API_KEY) {
    return json(503, {
      error: "The agent is not configured (missing model credential).",
    });
  }

  const body = (await req.json().catch(() => null)) as {
    messages?: UIMessage[];
  } | null;
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  if (messages.length === 0) {
    return json(400, { error: "Invalid request (messages required)." });
  }

  // One span per agent turn, on OUR tracer — no global provider involved.
  const turnSpan = telemetry.tracer.startSpan("agent_turn", {
    attributes: { "app.model": PLANNER_MODEL },
  });

  const result = streamText({
    model: PLANNER_MODEL,
    system: SYSTEM_PROMPT,
    // Abuse guard: bound the output cost of a single turn.
    maxOutputTokens: 1024,
    messages: await convertToModelMessages(messages),
    tools: {
      propose_plan: tool({
        description:
          "Propose an execution plan over registered capabilities only. The server validates the plan, computes the cost estimate and enforces the cost cap.",
        // The sandbox wall: only currently-dispatchable ids fit through.
        inputSchema: proposePlanInputSchema,
        execute: async (proposedPlan) => {
          try {
            // Server re-validation: never trust that the schema was the
            // only gate on the way in.
            const plan = validatePlan(proposedPlan);
            const estimate = estimatePlan(plan); // server truth, not LLM math
            assertWithinCostCap(estimate, MAX_PLAN_CREDITS);
            const { jobId } = await dispatchPlan(plan, estimate, callerToken);
            return {
              status: "accepted" as const,
              jobId,
              estimatedCredits: estimate.total,
              breakdown: estimate.breakdown,
            };
          } catch (err) {
            if (
              err instanceof PlanValidationError ||
              err instanceof CostCapExceededError
            ) {
              // Structured refusal: the model relays it and re-plans smaller.
              return { status: "rejected" as const, reason: err.message };
            }
            throw err;
          }
        },
      }),
    },
    // Step cap: plan → tool result → wrap-up. No unbounded agent loops.
    stopWhen: stepCountIs(3),
    onFinish: ({ usage, finishReason }) => {
      turnSpan.setAttributes({
        "app.finish_reason": String(finishReason),
        "app.tokens_out": usage?.outputTokens ?? 0,
      });
    },
  });

  return result.toUIMessageStreamResponse({
    onEnd: () => {
      turnSpan.end();
      // Serverless: drain the span batch BEFORE the sandbox can be frozen,
      // or the telemetry for this turn dies with it. Best-effort by design.
      void telemetry.flush();
    },
  });
}
