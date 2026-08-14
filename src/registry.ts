/**
 * Capability registry — typed, frozen config loaded at boot.
 *
 * The registry JSON is the fixed, pre-vetted set of capabilities the agent may
 * plan over. This is the AGENT SANDBOX: application code references
 * capabilities by `id` only and can never target anything outside this list.
 * `requireCapability` is the single sandbox chokepoint.
 *
 * The loader is dependency-free (no zod import) so it stays safe to import
 * from client bundles; the full Zod schema of the file lives in plan.ts
 * (`registryFileSchema`) and re-validates on server-side plan paths and in CI.
 */
import registryJson from "./registry.demo.json";

/** The only pricing source — server-side estimates derive from this. */
export interface CostRule {
  unit: "per_call" | "per_result";
  credits: number;
}

/** Governance metadata: where the capability is in its life. */
export type Lifecycle = "planned" | "beta" | "stable" | "deprecated";
/** Governance metadata: how long this capability's output may be kept. */
export type Retention = "none" | "session" | "30d" | "indefinite";

export interface Capability {
  id: string;
  label: string;
  description: string;
  /** Human hint for the system prompt; params stay free-form JSON in plans. */
  params_hint: string;
  cost_rule: CostRule;
  /** Whether an executor for this capability is wired end-to-end today. */
  dispatchable: boolean;
  lifecycle: Lifecycle;
  retention: Retention;
}

export interface Registry {
  version: string;
  globalRules: readonly string[];
  capabilities: ReadonlyMap<string, Capability>;
}

const LIFECYCLES: readonly string[] = ["planned", "beta", "stable", "deprecated"];
const RETENTIONS: readonly string[] = ["none", "session", "30d", "indefinite"];
const COST_UNITS: readonly string[] = ["per_call", "per_result"];

function fail(id: string, msg: string): never {
  throw new Error(`registry: capability "${id}" ${msg}`);
}

/**
 * Fail-fast structural checks. A malformed registry must crash the process at
 * import time — a registry that loads wrong is a sandbox with a hole in it.
 */
function assertCapability(c: Capability): void {
  if (typeof c.id !== "string" || c.id.length === 0)
    throw new Error("registry: capability with empty or missing id");
  if (typeof c.label !== "string" || c.label.length === 0)
    fail(c.id, "has an empty label");
  if (typeof c.description !== "string" || c.description.length === 0)
    fail(c.id, "has an empty description");
  if (typeof c.params_hint !== "string") fail(c.id, "is missing params_hint");
  if (!COST_UNITS.includes(c.cost_rule?.unit))
    fail(c.id, `has invalid cost_rule.unit "${String(c.cost_rule?.unit)}"`);
  if (!Number.isInteger(c.cost_rule.credits) || c.cost_rule.credits < 0)
    fail(c.id, `has invalid cost_rule.credits (${String(c.cost_rule.credits)})`);
  if (typeof c.dispatchable !== "boolean")
    fail(c.id, "has a non-boolean dispatchable flag");
  if (!LIFECYCLES.includes(c.lifecycle))
    fail(c.id, `has invalid lifecycle "${String(c.lifecycle)}"`);
  if (!RETENTIONS.includes(c.retention))
    fail(c.id, `has invalid retention "${String(c.retention)}"`);
  // Cross-field governance rule: nothing still "planned" or already
  // "deprecated" may be marked dispatchable — the flag and the lifecycle
  // must agree, loudly, at load time.
  if (c.dispatchable && (c.lifecycle === "planned" || c.lifecycle === "deprecated"))
    fail(c.id, `is marked dispatchable but its lifecycle is "${c.lifecycle}"`);
}

/**
 * Parse and freeze a raw registry document. Exported so tests (and alternate
 * registries) can exercise the assertions directly; the module-level singleton
 * below is what the rest of the library uses.
 */
export function loadRegistry(raw: unknown): Registry {
  if (typeof raw !== "object" || raw === null)
    throw new Error("registry: document is not an object");
  const doc = raw as {
    _meta?: { version?: unknown };
    global_rules?: unknown;
    capabilities?: unknown;
  };
  if (typeof doc._meta?.version !== "string")
    throw new Error("registry: missing _meta.version");
  if (!Array.isArray(doc.global_rules) || doc.global_rules.some((r) => typeof r !== "string"))
    throw new Error("registry: global_rules must be an array of strings");
  if (!Array.isArray(doc.capabilities) || doc.capabilities.length === 0)
    throw new Error("registry: capabilities must be a non-empty array");

  const byId = new Map<string, Capability>();
  for (const entry of doc.capabilities as Capability[]) {
    assertCapability(entry);
    if (byId.has(entry.id))
      throw new Error(`registry: duplicate capability id "${entry.id}"`);
    byId.set(
      entry.id,
      Object.freeze({
        ...entry,
        cost_rule: Object.freeze({ ...entry.cost_rule }),
      }),
    );
  }
  return Object.freeze({
    version: doc._meta.version,
    globalRules: Object.freeze([...(doc.global_rules as string[])]),
    capabilities: byId,
  });
}

const registry = loadRegistry(registryJson);

/** The registry's non-negotiable global rules, verbatim. */
export const GLOBAL_RULES: readonly string[] = registry.globalRules;

/** All registered capability ids — the agent's entire allowed vocabulary. */
export const CAPABILITY_IDS: readonly string[] = Object.freeze([
  ...registry.capabilities.keys(),
]);

/** Thrown when code or agent output references an id not in the registry. */
export class UnknownCapabilityError extends Error {
  constructor(id: string) {
    super(
      `unknown capability "${id}" — the agent may only plan over registered capabilities (AGENT SANDBOX)`,
    );
    this.name = "UnknownCapabilityError";
  }
}

export function getCapability(id: string): Capability | undefined {
  return registry.capabilities.get(id);
}

export function isRegisteredCapability(id: string): boolean {
  return registry.capabilities.has(id);
}

/** Resolve a capability or throw — the sandbox chokepoint. */
export function requireCapability(id: string): Capability {
  const cap = registry.capabilities.get(id);
  if (!cap) throw new UnknownCapabilityError(id);
  return cap;
}

/** List capabilities, optionally filtered. */
export function listCapabilities(filter?: {
  dispatchable?: boolean;
  lifecycle?: Lifecycle;
}): Capability[] {
  let out = [...registry.capabilities.values()];
  if (filter?.dispatchable !== undefined)
    out = out.filter((c) => c.dispatchable === filter.dispatchable);
  if (filter?.lifecycle) out = out.filter((c) => c.lifecycle === filter.lifecycle);
  return out;
}
