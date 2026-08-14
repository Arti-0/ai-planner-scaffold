# ai-planner-scaffold

**The LLM is a planner, never an enforcer.** A small TypeScript scaffold for
production AI agents where the model can *talk* and *propose* — but every
consequential decision (what can run, what it costs, who it runs as) is made
by typed server code the model cannot reach around.

## The thesis

Most agent incidents are the same incident: the model was handed enforcement
power it should never have had. This scaffold inverts that:

- **The registry is the sandbox.** A frozen, load-time-validated capability
  registry (`src/registry.demo.json` + Zod schema) is the agent's *entire*
  vocabulary. Application code resolves capabilities through one chokepoint
  (`requireCapability`), which throws on anything unregistered.
- **The type system narrows what the model can even ask for.** The agent gets
  exactly one tool, `propose_plan`. Its Zod input schema's capability-id enum
  is built from `DISPATCHABLE_IDS` — only capabilities that are wired
  end-to-end *today*. A non-dispatchable or unknown id is a schema error
  before any application code runs. The demo registry ships one
  registered-but-not-dispatchable entry (`report_export`) precisely so the
  tests can prove the wall exists.
- **Prices are server truth.** The model never computes a cost. `estimatePlan`
  derives estimates from the registry's `cost_rule`s; `assertWithinCostCap`
  is a hard ceiling enforced after estimation and before execution. The model
  may *relay* the number, never *produce* it.
- **One source of truth for "dispatchable".** `src/plannable.ts` feeds both
  the planner (tool schema + prompt menu) and the validator, so the layers
  cannot drift apart.

## The flow

```
user
 └─→ route handler            (auth → rate limit → credential check)
      └─→ LLM                 (system prompt lists registry capabilities + server-derived prices)
           └─→ propose_plan   (tool schema enum = dispatchable capability ids ONLY)
                └─→ server    validatePlan  → re-check every step against the registry
                              estimatePlan  → cost from cost_rules, never from the LLM
                              cost cap      → hard ceiling, or structured rejection
                              dispatch      → under the CALLER's token, never god-mode
```

Every fence is enforced twice: once in the schema the model faces, once in
`validatePlan` on the server. Layers get bypassed one at a time; the answer
must not change.

## What's in the box

| File | What it is |
| --- | --- |
| `src/registry.demo.json` | Demo capability registry (weather, search, sentiment, unit conversion) with `cost_rule`, `dispatchable`, and governance metadata (`lifecycle`, `retention`) |
| `src/registry.ts` | Frozen typed loader, fail-fast structural assertions, `UnknownCapabilityError`, the `requireCapability` chokepoint |
| `src/plannable.ts` | The single `isDispatchable` predicate + `DISPATCHABLE_IDS` |
| `src/plan.ts` | Plan schemas (full + narrowed `proposePlanInputSchema`), `validatePlan`, `estimatePlan`, `assertWithinCostCap`, and a Zod schema of the registry file itself |
| `src/rate-limit.ts` | `RateLimiter` interface + in-memory sliding window + fail-open `checkRateLimit` |
| `src/telemetry.ts` | Explicit `NodeTracerProvider` (accepts any `SpanProcessor`) with a flush-before-exit helper |
| `examples/next-route.ts` | The whole thing wired into one framework-free `(Request) => Response` handler |
| `tests/` | The guardrail machinery under test — no LLM calls anywhere |

## Why the rate limiter fails open

The limiter guards *LLM spend*, not security. If its backing store is
unconfigured or briefly down, the correct failure mode is "agent keeps
working, unthrottled, with a warning" — not "product is down because the
throttle is". `checkRateLimit` returns `false` only on a positive
over-the-limit verdict; an absent limiter or a throwing store logs and lets
the request through. Anything where fail-open would be dangerous (authz,
billing) must not be built as a `RateLimiter`.

## Why the OpenTelemetry provider is explicit

`provider.register()` mutates process-global state, and whether it sticks
depends on import order and which runtime (dev server, test runner,
serverless worker) got there first. `createTelemetry` instead returns an
isolated handle — you pass its `tracer` to whatever emits spans. Two
consequences the tests pin down:

1. **Isolation**: two handles never see each other's spans.
2. **Flush before serverless death**: span processors batch, and a serverless
   sandbox is frozen the moment the response ends. Call `telemetry.flush()`
   (best-effort, never throws) at the end of every request or the turn's
   spans die with the sandbox.

Bring any `SpanProcessor`: an OTLP exporter, a vendor processor that turns
`gen_ai.*` spans into analytics events (PostHog and similar products publish
one), or `InMemorySpanExporter` in tests.

## Quickstart

```sh
bun install
bun run typecheck && bun run lint && bun run test
```

Then read `examples/next-route.ts` top to bottom — it is the whole
architecture in ~200 lines. To adapt it:

1. Replace `src/registry.demo.json` with your domain's capabilities. The
   loader, plan schema, tool enum and estimator all adapt; a malformed
   registry fails at import time, and `registryFileSchema` fails it in CI.
2. Implement `dispatchPlan` against your execution layer, keeping its one
   contract: it runs under the **caller's** token, and the executing layer
   re-validates ownership. The route holds no god-mode credential.
3. Swap the in-memory limiter for a shared-store implementation of
   `RateLimiter` if you run more than one instance.
4. Add a real `SpanProcessor` and set your model gateway credential
   (`AI_GATEWAY_API_KEY`) and `PLANNER_MODEL`.

## Scope, honestly

This is a scaffold, not a platform. It gives you the guardrail skeleton —
registry, narrowing, validation, estimation, caps, throttling, telemetry —
and deliberately stops where execution begins. Bring your own execution
layer, persistence, auth verification, and billing settlement. The demo
capabilities return nothing; the point is what the model *cannot* do, and
that part is fully tested.

## License

MIT © 2026 Andréas Bodin
