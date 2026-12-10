import assert from "node:assert/strict";
import { test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { insertOtelSpans } from "@/lib/ingest/otlp/queries";
import type { NewOtelSpan } from "@/lib/ingest/otlp/schema";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { otelTraceSummaries } from "@/lib/synthesis/traces/schema";
import { refreshTraceSummaries, type TraceSummaryRefreshDb } from "./summary-refresh";

// RP-1803: the per-run columns the investigations took from otel_spans by hand.

const ORGANIZATION_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const TRACE_ID = "0000000000000000000000000000000a";
const ROOT = "0000000000000001";

type TestDb = TraceSummaryRefreshDb &
  NonNullable<Parameters<typeof insertOtelSpans>[2]> &
  Pick<ReturnType<typeof getDb>, "select">;

test("refresh stores tool_calls, llm_calls, first_input_tokens, idle_ms and max_gap_ms", async () => {
  const { client, db } = await setup();
  // Root 0 s..18 s. Model 0..2, tools 2..3, 3..4, 4..5, a 10 s gap, model 15..17, then 1 s idle.
  await insertOtelSpans(
    PROJECT_ID,
    [
      span(1, { spanId: ROOT, parentSpanId: null, name: "agent.run" }, 0, 18_000),
      span(
        2,
        {
          spanClass: "llm_call",
          model: "gpt-5",
          inputTokens: 100,
          outputTokens: 5,
          ttftMs: 300,
          attributes: { "gen_ai.response.finish_reasons": ["tool_calls"] },
        },
        0,
        2_000,
      ),
      span(3, { spanClass: "tool", name: "execute_tool search" }, 2_000, 1_000),
      span(4, { spanClass: "tool", name: "execute_tool fetch" }, 3_000, 1_000),
      span(5, { spanClass: "tool", name: "execute_tool fetch" }, 4_000, 1_000),
      span(
        6,
        {
          spanClass: "llm_call",
          model: "gpt-5",
          inputTokens: 300,
          outputTokens: 9,
          ttftMs: 1_500,
          attributes: { "gen_ai.response.finish_reasons": ["end_turn"] },
        },
        15_000,
        2_000,
      ),
      // A cost-only wrapper stored as llm_call before the anchor fix (RP-1793): no model, no tokens.
      span(7, { spanClass: "llm_call", name: "agent.step" }, 14_500, 3_000),
    ],
    db,
  );

  await refreshTraceSummaries({ visibilityLagMs: 0 }, db);

  const [row] = await db
    .select({
      toolCalls: otelTraceSummaries.toolCalls,
      llmCalls: otelTraceSummaries.llmCalls,
      firstInputTokens: otelTraceSummaries.firstInputTokens,
      idleMs: otelTraceSummaries.idleMs,
      maxGapMs: otelTraceSummaries.maxGapMs,
      finishReason: otelTraceSummaries.finishReason,
      ttftMs: otelTraceSummaries.ttftMs,
    })
    .from(otelTraceSummaries);
  assert.equal(row?.llmCalls, 2);
  // RP-1807: the slowest first token of the run's model calls, so one stall shows.
  assert.equal(row?.ttftMs, 1_500);
  // RP-1806: the last model call's reason, with the provider's alias made the common word.
  assert.equal(row?.finishReason, "stop");
  assert.equal(row?.toolCalls, 3);
  assert.equal(row?.firstInputTokens, 100);
  // The wrapper is not work: 5..15 and 17..18 are idle.
  assert.equal(row?.idleMs, 11_000);
  assert.ok((row?.maxGapMs ?? 0) >= 10_000, `max_gap_ms ${row?.maxGapMs}`);
  assert.equal(row?.maxGapMs, 10_000);
  await client.close();
});

test("a run with no model or tool span gets zero counts and no idle figures", async () => {
  const { client, db } = await setup();
  await insertOtelSpans(PROJECT_ID, [span(1, { spanId: ROOT, parentSpanId: null }, 0, 1_000)], db);

  await refreshTraceSummaries({ visibilityLagMs: 0 }, db);

  const [row] = await db
    .select({
      toolCalls: otelTraceSummaries.toolCalls,
      llmCalls: otelTraceSummaries.llmCalls,
      firstInputTokens: otelTraceSummaries.firstInputTokens,
      idleMs: otelTraceSummaries.idleMs,
      maxGapMs: otelTraceSummaries.maxGapMs,
      finishReason: otelTraceSummaries.finishReason,
      ttftMs: otelTraceSummaries.ttftMs,
    })
    .from(otelTraceSummaries);
  assert.deepEqual(row, {
    toolCalls: 0,
    llmCalls: 0,
    firstInputTokens: null,
    idleMs: null,
    maxGapMs: null,
    finishReason: null,
    ttftMs: null,
  });
  await client.close();
});

// RAT-2130: run_failed, the shared failed-run rule, so a session can read its last run.
test("a failed tool step the run recovered from leaves run_failed false; has_error stays true", async () => {
  const { client, db } = await setup();
  await insertOtelSpans(
    PROJECT_ID,
    [
      span(1, { spanId: ROOT, parentSpanId: null, name: "agent.run" }, 0, 5_000),
      span(2, { spanClass: "tool", name: "execute_tool fetch", statusCode: 2 }, 0, 1_000),
      span(3, { spanClass: "llm_call", model: "gpt-5" }, 2_000, 1_000),
    ],
    db,
  );
  await refreshTraceSummaries({ visibilityLagMs: 0 }, db);
  assert.deepEqual(await failure(db), { hasError: true, runFailed: false });
  await client.close();
});

test("a failed last model call sets run_failed", async () => {
  const { client, db } = await setup();
  await insertOtelSpans(
    PROJECT_ID,
    [
      span(1, { spanId: ROOT, parentSpanId: null, name: "agent.run" }, 0, 5_000),
      span(2, { spanClass: "llm_call", model: "gpt-5" }, 0, 1_000),
      span(3, { spanClass: "llm_call", model: "gpt-5", statusCode: 2 }, 2_000, 1_000),
    ],
    db,
  );
  await refreshTraceSummaries({ visibilityLagMs: 0 }, db);
  assert.deepEqual(await failure(db), { hasError: true, runFailed: true });
  await client.close();
});

test("a root span that reports a failed outcome sets run_failed with no error span", async () => {
  const { client, db } = await setup();
  await insertOtelSpans(
    PROJECT_ID,
    [
      span(
        1,
        {
          spanId: ROOT,
          parentSpanId: null,
          name: "agent.run",
          attributes: { "ratel.run.outcome": "failed" },
        },
        0,
        5_000,
      ),
      span(2, { spanClass: "llm_call", model: "gpt-5" }, 0, 1_000),
    ],
    db,
  );
  await refreshTraceSummaries({ visibilityLagMs: 0 }, db);
  assert.deepEqual(await failure(db), { hasError: false, runFailed: true });
  await client.close();
});

async function failure(db: TestDb) {
  const [row] = await db
    .select({ hasError: otelTraceSummaries.hasError, runFailed: otelTraceSummaries.runFailed })
    .from(otelTraceSummaries);
  return row;
}

async function setup() {
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORGANIZATION_ID}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug)
    values ('${PROJECT_ID}', '${ORGANIZATION_ID}', 'Agent', 'agent');
  `);
  return { client, db: drizzle(client, { schema }) as unknown as TestDb };
}

/** A span of the one fixture trace, `offsetMs` after the run starts, a child of the root by default. */
function span(
  n: number,
  overrides: Partial<NewOtelSpan>,
  offsetMs: number,
  durationMs: number,
): NewOtelSpan {
  const startedAt = new Date(Date.parse("2026-07-30T10:00:00.000Z") + offsetMs);
  return {
    id: `00000000-0000-8000-8000-${n.toString(16).padStart(12, "0")}`,
    projectId: PROJECT_ID,
    receivedAt: new Date("2026-07-30T08:00:00.000Z"),
    traceId: TRACE_ID,
    spanId: n.toString(16).padStart(16, "0"),
    parentSpanId: ROOT,
    name: "chat",
    kind: 1,
    spanClass: "other",
    startedAt,
    endedAt: new Date(startedAt.getTime() + durationMs),
    durationMs,
    statusCode: 1,
    serviceName: "fixture-agent",
    scopeName: "fixture",
    operationName: null,
    providerName: null,
    model: null,
    inputTokens: null,
    outputTokens: null,
    cachedTokens: null,
    reasoningTokens: null,
    costUsd: null,
    searchOrigin: null,
    searchTarget: null,
    searchQuery: null,
    searchTopK: null,
    searchHitCount: null,
    experimentName: null,
    experimentArm: null,
    experimentRole: null,
    experimentAttrs: {},
    attributes: {},
    attrsTruncated: false,
    ...overrides,
  };
}
