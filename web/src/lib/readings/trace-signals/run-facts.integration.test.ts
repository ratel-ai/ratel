import assert from "node:assert/strict";
import { test } from "node:test";
import type { NewOtelSpan } from "@/lib/ingest/otlp/schema";
import { seedSpans, seedTraceEvents } from "@/lib/platform/clickhouse/seed/test-support";
import { testProcessClickHouse } from "@/lib/platform/clickhouse/test-support";
import { PROJECT_ID, setupDb } from "@/lib/readings/trace-signals/signals/integration-support";
import { loadOtelFacts } from "@/lib/readings/trace-signals/signals/otel-facts-query";

/**
 * The run facts Run steps read, against a real schema (ADR-0020): an agent host's spans as Beluga
 * MCP sends them (an `invoke_agent` root, its tool calls, no model spans), the root facts the
 * run-level issues read, and an emitter's own argument hash.
 */

const WINDOW = { start: new Date("2026-11-01T00:00:00Z"), end: new Date("2026-11-20T00:00:00Z") };
let spanCounter = 0;

async function insertSpan(span: {
  traceId: string;
  parent: string | null;
  operation: string;
  name?: string;
  status?: number;
  attributes?: Record<string, unknown>;
  at?: string;
  spanClass?: string;
}): Promise<string> {
  spanCounter += 1;
  const spanId = spanCounter.toString(16).padStart(16, "0");
  const at = new Date(span.at ?? "2026-11-10T12:00:00Z");
  const row: NewOtelSpan & { projectId: string } = {
    id: `00000000-0000-4000-8000-${spanCounter.toString().padStart(12, "0")}`,
    projectId: PROJECT_ID,
    traceId: span.traceId,
    spanId,
    parentSpanId: span.parent,
    name: span.name ?? span.operation,
    kind: 1,
    spanClass: span.spanClass ?? (span.operation === "execute_tool" ? "tool" : "other"),
    startedAt: at,
    endedAt: at,
    durationMs: 10,
    statusCode: span.status ?? 0,
    operationName: span.operation,
    attributes: span.attributes ?? {},
  };
  await seedSpans([row]);
  return spanId;
}

async function agentRun(
  traceId: string,
  root: { status?: number; attributes?: Record<string, unknown> },
  tools: readonly Record<string, unknown>[],
) {
  const rootId = await insertSpan({
    traceId,
    parent: null,
    operation: "invoke_agent",
    name: "invoke_agent claude",
    ...root,
  });
  for (const attributes of tools)
    await insertSpan({ traceId, parent: rootId, operation: "execute_tool", attributes });
}

test("an agent host's roots read as run facts, only when asked for", async () => {
  await setupDb();
  const named = { "gen_ai.agent.name": "codex" };
  await agentRun(
    "a".repeat(32),
    { attributes: { "service.version": "3.8.0", "ratel.run.outcome": "ok" } },
    [named, named],
  );
  await agentRun(
    "b".repeat(32),
    { attributes: { "service.version": "3.8.0", "ratel.run.outcome": "failed" } },
    [named],
  );
  await agentRun("c".repeat(32), { status: 2, attributes: { "service.version": "3.7.0" } }, [{}]);

  const off = await loadOtelFacts(PROJECT_ID, WINDOW);
  assert.equal(off?.roots, undefined, "not asked for: the root spans are not read");
  assert.equal(off?.toolNaming, undefined);
  const facts = await loadOtelFacts(PROJECT_ID, WINDOW, undefined, undefined, { runFacts: true });
  assert.deepEqual(facts?.roots?.get("a".repeat(32)), {
    failed: false,
    version: "3.8.0",
    runAttrs: true,
    agentRun: true,
  });
  assert.equal(facts?.roots?.get("b".repeat(32))?.failed, true, "a failed ratel.run.outcome");
  assert.equal(facts?.roots?.get("c".repeat(32))?.failed, true, "an error status");
  assert.equal(facts?.roots?.get("c".repeat(32))?.runAttrs, false);
  assert.deepEqual(facts?.toolNaming?.get("c".repeat(32)), { tools: 1, unnamed: 1 });
  assert.deepEqual(facts?.toolNaming?.get("a".repeat(32)), { tools: 2, unnamed: 0 });
});

test("a failed root read drops the root facts only, never the rest of the OTel facts", async () => {
  await setupDb();
  const at = new Date("2026-11-10T12:00:00Z");
  await seedTraceEvents([
    {
      id: "99999999-9999-4999-8999-999999999999",
      projectId: PROJECT_ID,
      type: "invoke_error",
      sessionId: "s-1",
      occurredAt: at,
      receivedAt: at,
      clientEventId: "e-1",
      traceId: "f".repeat(32),
      ingestSource: "otlp",
      errorMessage: "timeout",
      payload: {},
    },
  ]);
  // The spans' table out of the way for the read: the root and tool-naming reads fail.
  const { client } = testProcessClickHouse()!;
  await client.command({ query: "RENAME TABLE spans TO spans_hidden" });
  const facts = await loadOtelFacts(PROJECT_ID, WINDOW, undefined, undefined, {
    runFacts: true,
  }).finally(() => client.command({ query: "RENAME TABLE spans_hidden TO spans" }));
  assert.ok(facts, "the facts still load");
  assert.equal(facts.stepFacts.get("99999999-9999-4999-8999-999999999999")?.errorType, "timeout");
  assert.equal(facts.roots?.size, 0);
  assert.equal(facts.toolNaming?.size, 0);
});

test("an emitter's own argument hash is read only when asked for (flows on)", async () => {
  await setupDb();
  const at = new Date("2026-11-10T12:00:00Z");
  await seedTraceEvents([
    {
      id: "88888888-8888-4888-8888-888888888888",
      projectId: PROJECT_ID,
      type: "invoke_end",
      sessionId: "s-1",
      occurredAt: at,
      receivedAt: at,
      clientEventId: "e-1",
      traceId: "9".repeat(32),
      ingestSource: "otlp",
      payload: { sent_arg_hash: "h-1" },
    },
  ]);
  const id = "88888888-8888-4888-8888-888888888888";
  const off = await loadOtelFacts(PROJECT_ID, WINDOW);
  assert.equal(off?.stepFacts.get(id)?.argHash ?? null, null, "off: as before RTL-410");
  const on = await loadOtelFacts(PROJECT_ID, WINDOW, undefined, undefined, {
    emitterArgHash: true,
  });
  assert.equal(on?.stepFacts.get(id)?.argHash, "h-1");
});
