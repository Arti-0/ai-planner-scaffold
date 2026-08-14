import { describe, expect, it } from "vitest";
import {
  CostCapExceededError,
  PlanValidationError,
  assertWithinCostCap,
  estimatePlan,
  planSchema,
  proposePlanInputSchema,
  registryFileSchema,
  validatePlan,
} from "../src/plan";
import { DISPATCHABLE_IDS } from "../src/plannable";
import registryJson from "../src/registry.demo.json";

function step(capabilityId: string, expectedResults = 1) {
  return { capabilityId, params: {}, expectedResults };
}

function plan(...steps: ReturnType<typeof step>[]) {
  return { objective: "demo", steps };
}

describe("proposePlanInputSchema — the sandbox wall the model faces", () => {
  it("only contains currently-dispatchable ids", () => {
    expect([...DISPATCHABLE_IDS]).toEqual([
      "weather_lookup",
      "web_search",
      "sentiment_sample",
      "unit_convert",
    ]);
    expect(DISPATCHABLE_IDS).not.toContain("report_export");
  });

  it("accepts a plan over dispatchable capabilities", () => {
    const result = proposePlanInputSchema.safeParse(
      plan(step("weather_lookup"), step("web_search", 10)),
    );
    expect(result.success).toBe(true);
  });

  it("REJECTS a registered but non-dispatchable id", () => {
    const result = proposePlanInputSchema.safeParse(plan(step("report_export")));
    expect(result.success).toBe(false);
  });

  it("REJECTS an unknown id", () => {
    const result = proposePlanInputSchema.safeParse(plan(step("shell_exec")));
    expect(result.success).toBe(false);
  });

  it("rejects overlong plans (max 5 steps)", () => {
    const result = proposePlanInputSchema.safeParse(
      plan(...Array.from({ length: 6 }, () => step("weather_lookup"))),
    );
    expect(result.success).toBe(false);
  });

  it("rejects empty plans and out-of-bounds expectedResults", () => {
    expect(proposePlanInputSchema.safeParse(plan()).success).toBe(false);
    expect(
      proposePlanInputSchema.safeParse(plan(step("web_search", 0))).success,
    ).toBe(false);
    expect(
      proposePlanInputSchema.safeParse(plan(step("web_search", 101))).success,
    ).toBe(false);
  });
});

describe("validatePlan — server-side re-validation", () => {
  it("returns the parsed plan for a valid input", () => {
    const p = validatePlan(plan(step("weather_lookup"), step("unit_convert")));
    expect(p.steps).toHaveLength(2);
  });

  it("rejects bad shapes", () => {
    expect(() => validatePlan(null)).toThrow();
    expect(() => validatePlan({ objective: "x" })).toThrow();
    expect(() => validatePlan({ objective: "", steps: [] })).toThrow();
  });

  it("rejects overlong plans (max 10 steps at the storage schema)", () => {
    expect(() =>
      validatePlan(
        plan(...Array.from({ length: 11 }, () => step("weather_lookup"))),
      ),
    ).toThrow();
  });

  it("rejects unknown capability ids at the schema (enum) layer", () => {
    expect(() => validatePlan(plan(step("shell_exec")))).toThrow();
  });

  it("rejects a registered but non-dispatchable capability", () => {
    // planSchema admits report_export (it IS registered) …
    expect(planSchema.safeParse(plan(step("report_export"))).success).toBe(true);
    // … but validatePlan refuses to let it execute.
    expect(() => validatePlan(plan(step("report_export")))).toThrow(
      PlanValidationError,
    );
    expect(() => validatePlan(plan(step("report_export")))).toThrow(
      /not dispatchable/,
    );
  });

  it("rejects a capability appearing twice", () => {
    expect(() =>
      validatePlan(plan(step("web_search"), step("web_search"))),
    ).toThrow(/more than once/);
  });
});

describe("estimatePlan — prices are server truth", () => {
  it("charges per_call capabilities once regardless of expectedResults", () => {
    const estimate = estimatePlan(validatePlan(plan(step("weather_lookup", 50))));
    expect(estimate.total).toBe(1);
    expect(estimate.breakdown[0]?.subtotal).toBe(1);
  });

  it("charges per_result capabilities by expectedResults", () => {
    // web_search: 2 credits per result × 10 expected results.
    const estimate = estimatePlan(validatePlan(plan(step("web_search", 10))));
    expect(estimate.total).toBe(20);
  });

  it("totals across steps and prices free capabilities at zero", () => {
    const estimate = estimatePlan(
      validatePlan(
        plan(step("web_search", 5), step("sentiment_sample", 3), step("unit_convert", 99)),
      ),
    );
    // 5×2 + 3×3 + 0 = 19
    expect(estimate.total).toBe(19);
    expect(estimate.breakdown.map((b) => b.subtotal)).toEqual([10, 9, 0]);
  });
});

describe("assertWithinCostCap — the hard ceiling", () => {
  it("passes at or under the cap", () => {
    const estimate = estimatePlan(validatePlan(plan(step("web_search", 10))));
    expect(() => assertWithinCostCap(estimate, 20)).not.toThrow();
  });

  it("throws CostCapExceededError over the cap, carrying the numbers", () => {
    const estimate = estimatePlan(validatePlan(plan(step("web_search", 30))));
    try {
      assertWithinCostCap(estimate, 50);
      expect.unreachable("cap should have been exceeded");
    } catch (err) {
      expect(err).toBeInstanceOf(CostCapExceededError);
      const cap = err as CostCapExceededError;
      expect(cap.estimate.total).toBe(60);
      expect(cap.maxCredits).toBe(50);
    }
  });
});

describe("registryFileSchema — CI-level check of the registry file itself", () => {
  it("accepts the shipped demo registry", () => {
    expect(registryFileSchema.safeParse(registryJson).success).toBe(true);
  });

  it("rejects a capability with a malformed cost_rule", () => {
    const doc = structuredClone(registryJson) as {
      capabilities: { cost_rule: { credits: number } }[];
    };
    doc.capabilities[0]!.cost_rule.credits = -3;
    expect(registryFileSchema.safeParse(doc).success).toBe(false);
  });

  it("rejects a registry with no capabilities", () => {
    const doc = { ...structuredClone(registryJson), capabilities: [] };
    expect(registryFileSchema.safeParse(doc).success).toBe(false);
  });
});
