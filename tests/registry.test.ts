import { describe, expect, it } from "vitest";
import {
  CAPABILITY_IDS,
  UnknownCapabilityError,
  getCapability,
  isRegisteredCapability,
  listCapabilities,
  loadRegistry,
  requireCapability,
} from "../src/registry";
import registryJson from "../src/registry.demo.json";

/** A minimal valid registry document tests can mutate per case. */
function validDoc(): Record<string, unknown> {
  return {
    _meta: { version: "1.0.0" },
    global_rules: ["only registered capabilities"],
    capabilities: [
      {
        id: "weather_lookup",
        label: "Weather lookup",
        description: "Forecast for a location.",
        params_hint: "location",
        cost_rule: { unit: "per_call", credits: 1 },
        dispatchable: true,
        lifecycle: "stable",
        retention: "none",
      },
    ],
  };
}

function withCapability(patch: Record<string, unknown>): Record<string, unknown> {
  const doc = validDoc();
  const caps = doc.capabilities as Record<string, unknown>[];
  caps[0] = { ...caps[0], ...patch };
  return doc;
}

describe("loadRegistry structural assertions", () => {
  it("loads a valid document and freezes entries", () => {
    const registry = loadRegistry(validDoc());
    const cap = registry.capabilities.get("weather_lookup");
    expect(cap).toBeDefined();
    expect(Object.isFrozen(cap)).toBe(true);
    expect(Object.isFrozen(cap?.cost_rule)).toBe(true);
  });

  it("rejects a non-object document", () => {
    expect(() => loadRegistry(null)).toThrow(/not an object/);
    expect(() => loadRegistry("registry")).toThrow(/not an object/);
  });

  it("rejects a missing _meta.version", () => {
    const doc = validDoc();
    delete doc._meta;
    expect(() => loadRegistry(doc)).toThrow(/_meta\.version/);
  });

  it("rejects an empty capabilities array", () => {
    expect(() => loadRegistry({ ...validDoc(), capabilities: [] })).toThrow(
      /non-empty/,
    );
  });

  it("rejects duplicate capability ids", () => {
    const doc = validDoc();
    const caps = doc.capabilities as unknown[];
    caps.push(structuredClone(caps[0]));
    expect(() => loadRegistry(doc)).toThrow(/duplicate capability id/);
  });

  it("rejects an invalid cost_rule unit", () => {
    expect(() =>
      loadRegistry(
        withCapability({ cost_rule: { unit: "per_token", credits: 1 } }),
      ),
    ).toThrow(/cost_rule\.unit/);
  });

  it("rejects negative and non-integer credits", () => {
    expect(() =>
      loadRegistry(
        withCapability({ cost_rule: { unit: "per_call", credits: -1 } }),
      ),
    ).toThrow(/cost_rule\.credits/);
    expect(() =>
      loadRegistry(
        withCapability({ cost_rule: { unit: "per_call", credits: 0.5 } }),
      ),
    ).toThrow(/cost_rule\.credits/);
  });

  it("rejects a non-boolean dispatchable flag", () => {
    expect(() => loadRegistry(withCapability({ dispatchable: "yes" }))).toThrow(
      /dispatchable/,
    );
  });

  it("rejects unknown lifecycle and retention values", () => {
    expect(() => loadRegistry(withCapability({ lifecycle: "wip" }))).toThrow(
      /lifecycle/,
    );
    expect(() => loadRegistry(withCapability({ retention: "90d" }))).toThrow(
      /retention/,
    );
  });

  it("rejects a dispatchable capability whose lifecycle is planned or deprecated", () => {
    expect(() =>
      loadRegistry(withCapability({ lifecycle: "planned", dispatchable: true })),
    ).toThrow(/marked dispatchable/);
    expect(() =>
      loadRegistry(
        withCapability({ lifecycle: "deprecated", dispatchable: true }),
      ),
    ).toThrow(/marked dispatchable/);
  });
});

describe("the shipped demo registry", () => {
  it("loads (the module-level singleton is built from it)", () => {
    expect(() => loadRegistry(registryJson)).not.toThrow();
  });

  it("exposes all demo capability ids", () => {
    expect(CAPABILITY_IDS).toEqual([
      "weather_lookup",
      "web_search",
      "sentiment_sample",
      "unit_convert",
      "report_export",
    ]);
  });

  it("contains at least one non-dispatchable capability (proves narrowing has something to narrow away)", () => {
    expect(listCapabilities({ dispatchable: false }).length).toBeGreaterThan(0);
  });
});

describe("the sandbox chokepoint", () => {
  it("requireCapability throws UnknownCapabilityError for unknown ids", () => {
    expect(() => requireCapability("shell_exec")).toThrow(
      UnknownCapabilityError,
    );
    expect(() => requireCapability("shell_exec")).toThrow(/AGENT SANDBOX/);
  });

  it("requireCapability returns frozen entries for known ids", () => {
    const cap = requireCapability("weather_lookup");
    expect(cap.id).toBe("weather_lookup");
    expect(Object.isFrozen(cap)).toBe(true);
  });

  it("getCapability / isRegisteredCapability agree with the registry", () => {
    expect(getCapability("web_search")?.label).toBe("Web search");
    expect(getCapability("shell_exec")).toBeUndefined();
    expect(isRegisteredCapability("unit_convert")).toBe(true);
    expect(isRegisteredCapability("shell_exec")).toBe(false);
  });
});
