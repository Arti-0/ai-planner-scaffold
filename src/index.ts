/**
 * ai-planner-scaffold — the LLM is a planner, never an enforcer.
 *
 * Public surface: the capability registry (the sandbox), plan schemas and
 * server-side validation/estimation, the dispatchable-id source of truth,
 * a fail-open rate limiter, and explicit OpenTelemetry wiring.
 */
export {
  CAPABILITY_IDS,
  GLOBAL_RULES,
  UnknownCapabilityError,
  getCapability,
  isRegisteredCapability,
  listCapabilities,
  loadRegistry,
  requireCapability,
  type Capability,
  type CostRule,
  type Lifecycle,
  type Registry,
  type Retention,
} from "./registry";

export { DISPATCHABLE_IDS, isDispatchable } from "./plannable";

export {
  CostCapExceededError,
  PlanValidationError,
  assertWithinCostCap,
  estimatePlan,
  planSchema,
  planStepSchema,
  proposePlanInputSchema,
  registryFileSchema,
  validatePlan,
  type CostBreakdownItem,
  type CostEstimate,
  type Plan,
  type PlanStep,
} from "./plan";

export {
  SlidingWindowRateLimiter,
  checkRateLimit,
  type RateLimitResult,
  type RateLimiter,
  type SlidingWindowOptions,
} from "./rate-limit";

export {
  createTelemetry,
  type Telemetry,
  type TelemetryOptions,
} from "./telemetry";
