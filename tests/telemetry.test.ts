import { describe, expect, it } from "vitest";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  type SpanProcessor,
} from "@opentelemetry/sdk-trace-node";
import { createTelemetry } from "../src/telemetry";

describe("createTelemetry — explicit provider, no global registration", () => {
  it("routes spans to the provided SpanProcessor and flush resolves", async () => {
    const exporter = new InMemorySpanExporter();
    const telemetry = createTelemetry({
      serviceName: "test-service",
      spanProcessors: [new SimpleSpanProcessor(exporter)],
    });

    const span = telemetry.tracer.startSpan("agent_turn");
    span.setAttribute("app.step", 1);
    span.end();

    await expect(telemetry.flush()).resolves.toBeUndefined();
    const spans = exporter.getFinishedSpans();
    expect(spans).toHaveLength(1);
    expect(spans[0]?.name).toBe("agent_turn");
    expect(spans[0]?.resource.attributes["service.name"]).toBe("test-service");

    await telemetry.shutdown();
  });

  it("two handles are isolated — nothing leaks through a global", async () => {
    const exporterA = new InMemorySpanExporter();
    const exporterB = new InMemorySpanExporter();
    const a = createTelemetry({
      serviceName: "a",
      spanProcessors: [new SimpleSpanProcessor(exporterA)],
    });
    const b = createTelemetry({
      serviceName: "b",
      spanProcessors: [new SimpleSpanProcessor(exporterB)],
    });

    a.tracer.startSpan("only-in-a").end();
    await a.flush();
    await b.flush();

    expect(exporterA.getFinishedSpans()).toHaveLength(1);
    expect(exporterB.getFinishedSpans()).toHaveLength(0);
    await a.shutdown();
    await b.shutdown();
  });

  it("flush is best-effort: resolves even when a processor rejects", async () => {
    const warnings: string[] = [];
    const failing: SpanProcessor = {
      onStart: () => {},
      onEnd: () => {},
      forceFlush: () => Promise.reject(new Error("exporter down")),
      shutdown: () => Promise.resolve(),
    };
    const telemetry = createTelemetry({
      serviceName: "test-service",
      spanProcessors: [failing],
      warn: (m) => warnings.push(m),
    });

    await expect(telemetry.flush()).resolves.toBeUndefined();
    expect(warnings.join("\n")).toMatch(/flush failed/);
    expect(warnings.join("\n")).toMatch(/exporter down/);
  });

  it("shutdown resolves", async () => {
    const telemetry = createTelemetry({
      serviceName: "test-service",
      spanProcessors: [],
    });
    await expect(telemetry.shutdown()).resolves.toBeUndefined();
  });
});
