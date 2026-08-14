/**
 * The single source of truth for which registered capabilities are actually
 * dispatchable end-to-end today. Consumed by BOTH the planner (the
 * `propose_plan` tool's input schema + the system-prompt capability menu) and
 * the dispatcher/validator (`validatePlan`), so the layers cannot drift: a
 * capability is plannable iff `isDispatchable` says so, in exactly one place.
 */
import { listCapabilities, type Capability } from "./registry";

/**
 * Dispatchable = the registry flag says an executor is wired, and the
 * lifecycle has not moved past it. Change this predicate and the tool schema,
 * the prompt menu, and server-side validation all move together.
 */
export function isDispatchable(cap: Capability): boolean {
  return cap.dispatchable && cap.lifecycle !== "deprecated";
}

const ids = listCapabilities()
  .filter(isDispatchable)
  .map((c) => c.id);

if (ids.length === 0) {
  throw new Error(
    "plannable: no dispatchable capabilities in the registry — the planner tool would have an empty enum",
  );
}

/** Ids the LLM is allowed to put in a plan step — the narrowed enum. */
export const DISPATCHABLE_IDS = Object.freeze(ids) as readonly [
  string,
  ...string[],
];
