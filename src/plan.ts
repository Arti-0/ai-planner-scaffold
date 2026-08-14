/**
 * Capability plans — the structured JSON the LLM planner emits.
 *
 * The planner's output is untrusted input. Two fences, in order:
 *
 * 1. `proposePlanInputSchema` — what the model can even ASK for. Its
 *    capabilityId enum is narrowed to DISPATCHABLE_IDS, so a non-dispatchable
 *    or unknown id is a schema error before any application code runs.
 * 2. `validatePlan` — server-side re-validation of the full plan (also used
 *    for stored plans), enforcing dispatchability and structural rules again.
 *    Layers may be bypassed one at a time; the answer must not change.
 *
 * Pricing comes exclusively from the registry's cost_rule via `estimatePlan` —
 * never from the LLM. `assertWithinCostCap` is the hard server-side ceiling.
 */
import { z } from "zod";
import { CAPABILITY_IDS, requireCapability, type Capability } from "./registry";
import { DISPATCHABLE_IDS, isDispatchable } from "./plannable";

/** Bounded, JSON-safe step params (filters, locations, queries, …). */
const paramValueSchema = z.union([
  z.string().max(500),
  z.number(),
  z.boolean(),
  z.array(z.string().max(500)).max(50),
]);

/** A step over ANY registered capability (used for stored/replayed plans). */
export const planStepSchema = z.object({
  capabilityId: z.enum(CAPABILITY_IDS as [string, ...string[]]),
  params: z.record(z.string().max(100), paramValueSchema).default({}),
  /** Drives per_result estimates; executors may deliver fewer, never more. */
  expectedResults: z.number().int().min(1).max(100),
});

export const planSchema = z.object({
  /** Free-text intent, echoed into audit logs — never executed. */
  objective: z.string().min(1).max(500),
  steps: z.array(planStepSchema).min(1).max(10),
});

/**
 * The `propose_plan` tool's input schema — the sandbox wall the model faces.
 * Identical to planSchema except capabilityId is narrowed to the ids that are
 * dispatchable TODAY, and plans are shorter. The model cannot reference
 * `report_export` (registered but not dispatchable) any more than it can
 * reference an id that never existed: both are schema errors.
 */
export const proposePlanInputSchema = planSchema.extend({
  steps: z
    .array(
      planStepSchema.extend({
        capabilityId: z.enum(DISPATCHABLE_IDS as [string, ...string[]]),
      }),
    )
    .min(1)
    .max(5),
});

export type PlanStep = z.infer<typeof planStepSchema>;
export type Plan = z.infer<typeof planSchema>;

export class PlanValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlanValidationError";
  }
}

/**
 * Validate an untrusted plan (LLM output or stored plan JSON). Throws on
 * shape mismatch, unknown capability (via the id enum), a capability that is
 * not currently dispatchable, or a duplicated capability.
 */
export function validatePlan(input: unknown): Plan {
  const plan = planSchema.parse(input);
  const seen = new Set<string>();
  for (const step of plan.steps) {
    const cap = requireCapability(step.capabilityId);
    if (seen.has(cap.id)) {
      throw new PlanValidationError(
        `capability "${cap.id}" appears more than once in the plan`,
      );
    }
    seen.add(cap.id);
    if (!isDispatchable(cap)) {
      throw new PlanValidationError(
        `capability "${cap.id}" is not dispatchable (dispatchable: ${String(cap.dispatchable)}, lifecycle: ${cap.lifecycle})`,
      );
    }
  }
  return plan;
}

export interface CostBreakdownItem {
  capabilityId: string;
  label: string;
  unit: Capability["cost_rule"]["unit"];
  creditsPerUnit: number;
  expectedResults: number;
  subtotal: number;
}

export interface CostEstimate {
  total: number;
  breakdown: CostBreakdownItem[];
}

/**
 * Server-computed projected cost from registry cost rules. The model may
 * RELAY this number to the user; it never computes one.
 */
export function estimatePlan(plan: Plan): CostEstimate {
  const breakdown = plan.steps.map((step): CostBreakdownItem => {
    const cap = requireCapability(step.capabilityId);
    const units = cap.cost_rule.unit === "per_result" ? step.expectedResults : 1;
    return {
      capabilityId: cap.id,
      label: cap.label,
      unit: cap.cost_rule.unit,
      creditsPerUnit: cap.cost_rule.credits,
      expectedResults: step.expectedResults,
      subtotal: cap.cost_rule.credits * units,
    };
  });
  return {
    total: breakdown.reduce((sum, item) => sum + item.subtotal, 0),
    breakdown,
  };
}

export class CostCapExceededError extends Error {
  constructor(
    public readonly estimate: CostEstimate,
    public readonly maxCredits: number,
  ) {
    super(
      `plan estimate (${estimate.total} credits) exceeds the hard cap (${maxCredits} credits)`,
    );
    this.name = "CostCapExceededError";
  }
}

/**
 * The hard ceiling. Enforced server-side AFTER estimation and BEFORE any
 * execution — a plan the model talked the user into cannot spend past this.
 */
export function assertWithinCostCap(
  estimate: CostEstimate,
  maxCredits: number,
): void {
  if (estimate.total > maxCredits) {
    throw new CostCapExceededError(estimate, maxCredits);
  }
}

/**
 * Full Zod schema of the registry FILE itself. The dependency-free loader in
 * registry.ts fail-fasts at import; this schema is the stricter CI-level
 * check, so a malformed registry edit fails a test run, not production boot.
 */
export const registryFileSchema = z.object({
  _meta: z.looseObject({ version: z.string() }),
  global_rules: z.array(z.string()).min(1),
  capabilities: z
    .array(
      z.object({
        id: z.string().min(1),
        label: z.string().min(1),
        description: z.string().min(1),
        params_hint: z.string(),
        cost_rule: z.object({
          unit: z.enum(["per_call", "per_result"]),
          credits: z.number().int().min(0),
        }),
        dispatchable: z.boolean(),
        lifecycle: z.enum(["planned", "beta", "stable", "deprecated"]),
        retention: z.enum(["none", "session", "30d", "indefinite"]),
      }),
    )
    .min(1),
});
