import assert from "node:assert/strict";
import { test } from "node:test";
import type { Organization } from "@/lib/platform/organizations";
import { type PersistSpansDeps, persistDecodedSpans } from "./ingest-spans";
import type { OtelSpanRow } from "./span-rows";
import type { DecodedSpan } from "./types";

/**
 * A decision span is stored as it is sent, and nothing else is made of it: no model call, no tool
 * call and no search, so cost, tool statistics, the turn ledger and Agent health do not change.
 */

const T0 = 1_700_000_000_000;

function span(n: number, name: string, attributes: DecodedSpan["attributes"]): DecodedSpan {
  return {
    traceId: "b".repeat(32),
    spanId: String(n).repeat(16),
    parentSpanId: n === 1 ? null : "1".repeat(16),
    name,
    kind: 1,
    startUnixMs: T0 + n * 100,
    endUnixMs: T0 + n * 100 + 80,
    attributes: { "gen_ai.conversation.id": "c1", ...attributes },
    events: [],
    statusCode: 0,
    resourceAttributes: { "service.name": "library-desk" },
    scopeName: "library-desk",
  };
}

const run = [
  span(1, "invoke_agent library-desk", { "gen_ai.operation.name": "invoke_agent" }),
  span(2, "execute_tool search_books", {
    "gen_ai.operation.name": "execute_tool",
    "gen_ai.tool.name": "search_books",
  }),
  span(4, "chat claude-haiku-5-5", {
    "gen_ai.operation.name": "chat",
    "gen_ai.request.model": "claude-haiku-5-5",
    "gen_ai.usage.input_tokens": 1_000,
    "gen_ai.usage.output_tokens": 10,
  }),
];
const decision: DecodedSpan = {
  ...span(3, "decide book_relevance", {
    "ratel.decision.name": "book_relevance",
    "ratel.decision.removed_count": 3,
    "gen_ai.provider.name": "acme",
    "gen_ai.request.model": "claude-haiku-5-5",
    "gen_ai.usage.input_tokens": 900,
  }),
  events: [
    {
      name: "ratel.decision.item",
      timeUnixMs: T0 + 310,
      attributes: { "ratel.decision.item.id": "a-1", "ratel.decision.item.verdict": "keep" },
    },
  ],
};

async function persist(spans: DecodedSpan[]) {
  const events: unknown[] = [];
  const traceEvents: unknown[] = [];
  const spanRows: OtelSpanRow[] = [];
  const deps = {
    insertEventsWithMetrics: async (_: string, rows: unknown[]) => events.push(...rows),
    insertTraceEvents: async (_: string, rows: unknown[]) => {
      traceEvents.push(...rows);
      return { accepted: rows.length };
    },
    insertOtelSpans: async (_: string, rows: OtelSpanRow[]) => {
      spanRows.push(...rows);
      return { accepted: rows.length };
    },
    agentSpanDedupe: null,
    agentRunsEnabled: async () => true,
    traceTurns: { enqueueBuild: async () => ({ id: "job-1" }), scheduleProjectDrain: () => {} },
    logError: () => {},
    captureFailure: () => {},
  } as unknown as PersistSpansDeps;
  const result = await persistDecodedSpans(
    spans,
    {
      projectId: "p1",
      organization: { id: "o1", slug: "o1" } as Organization,
      endpoint: "/v1/traces",
    },
    deps,
  );
  assert.ok(result.ok);
  return { events, traceEvents, spanRows };
}

/** The rows without what changes from one ingest to the next. */
const stable = (rows: unknown[]) =>
  JSON.parse(
    JSON.stringify(rows, (key, value) =>
      /received|createdAt|^ts$/i.test(key) ? undefined : value,
    ),
  );

test("a decision adds one stored span, and no model call, tool call or search", async () => {
  const without = await persist(structuredClone(run));
  const withIt = await persist(structuredClone([...run, decision]));
  assert.equal(without.events.length, 1);
  assert.ok(without.traceEvents.length > 0);
  assert.deepEqual(stable(withIt.events), stable(without.events));
  assert.deepEqual(stable(withIt.traceEvents), stable(without.traceEvents));
  assert.equal(withIt.spanRows.length, without.spanRows.length + 1);
  const sum = (rows: OtelSpanRow[]) => rows.reduce((n, row) => n + Number(row.costUsd ?? 0), 0);
  assert.equal(sum(withIt.spanRows), sum(without.spanRows));
});

test("the stored decision keeps its counts and its items", async () => {
  const { spanRows } = await persist([decision]);
  assert.equal(spanRows[0]?.attributes["ratel.decision.removed_count"], 3);
  assert.deepEqual(spanRows[0]?.events?.[0]?.attributes, {
    "ratel.decision.item.id": "a-1",
    "ratel.decision.item.verdict": "keep",
  });
});
