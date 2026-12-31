import assert from "node:assert/strict";
import { test } from "node:test";
import {
  findTracesWithModelCalls,
  insertEventsWithMetrics,
  insertOtelSpans,
} from "@/lib/ingest/otlp/queries";
import { handleTracesRequest, type TracesHandlerDeps } from "@/lib/ingest/otlp/route-handler";
import { findRuntimeInvokes } from "@/lib/ingest/otlp/runtime-facts-query";
import { listToolCallStats } from "@/lib/ingest/runtime-events/tool-call-stats";
import { insertTraceEvents } from "@/lib/ingest/trace-events/queries";
import { clearTraceTables } from "@/lib/platform/clickhouse/test-rows";
import type { ApiKey } from "@/lib/platform/projects/schema";
import {
  type Db,
  PROJECT_ID,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";

/** Tool spans POSTed to the traces route, then the tool failure rate that MCP and the console show. */

const KEY: ApiKey = {
  id: "key-1",
  projectId: PROJECT_ID,
  name: "test",
  keyHash: "hash",
  keyPrefix: "rtl_abc",
  createdAt: new Date(),
  lastUsedAt: new Date(),
  revokedAt: null,
  expiresAt: null,
  scopes: ["*"],
  rateLimitPerMinute: null,
};
const UNSET = 0;
const OK = 1;
const ERROR = 2;

function routeDeps(db: Db): TracesHandlerDeps {
  return {
    scope: "ingest:traces",
    isDbConfigured: () => true,
    hashApiKey: (s) => `hashed:${s}`,
    findActiveApiKeyByHash: async () => KEY,
    touchApiKey: async () => {},
    insertEventsWithMetrics: (projectId, rows) => insertEventsWithMetrics(projectId, rows, db),
    insertTraceEvents: (projectId, events) => insertTraceEvents(projectId, events, db),
    insertOtelSpans: (projectId, rows) => insertOtelSpans(projectId, rows, db),
    shouldSampleRejection: () => true,
    logError: (message, err) => assert.fail(`${message}: ${String(err)}`),
    logWarn: () => {},
    findRuntimeInvokes: (projectId, probe) => findRuntimeInvokes(projectId, probe, db),
    traceTurns: { enqueueBuild: async () => null, scheduleProjectDrain: () => {} },
    agentSpanDedupe: {
      findTracesWithModelCalls: (projectId, traceIds) =>
        findTracesWithModelCalls(projectId, traceIds, db),
    },
  };
}

test("the failure rate of a tool counts its failed calls, not the failed things it returns", async () => {
  await clearTraceTables();
  const { client, db } = await setupDb();
  const now = Date.now();
  const calls: [tool: string, status: number, result: unknown][] = [
    ["get_order", OK, { id: "ord_1", status: "failed", total: 42 }],
    ["get_order", UNSET, { id: "ord_2", status: "failed", total: 7, error: "card_declined" }],
    ["get_order", OK, { id: "ord_3", status: "paid", total: 12 }],
    ["get_order", OK, { error: "not found" }],
    ["get_order", ERROR, null],
    ["get_span", OK, { spanId: "s-1", name: "chat", status: "Error", durationMs: 12 }],
  ];
  const spans = calls.map(([tool, code, result], i) => ({
    traceId: (i + 1).toString(16).padStart(32, "0"),
    spanId: (i + 1).toString(16).padStart(16, "0"),
    name: `execute_tool ${tool}`,
    kind: 1,
    startTimeUnixNano: `${now - 60_000 + i}000000`,
    endTimeUnixNano: `${now - 59_000 + i}000000`,
    status: { code },
    attributes: Object.entries({
      "gen_ai.operation.name": "execute_tool",
      "gen_ai.tool.name": tool,
      ...(result ? { "gen_ai.tool.call.result": JSON.stringify(result) } : {}),
    }).map(([key, stringValue]) => ({ key, value: { stringValue } })),
  }));
  const res = await handleTracesRequest(
    new Request("http://localhost/api/v1/traces", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer rtl_k" },
      body: JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans }] }] }),
    }),
    routeDeps(db),
  );
  assert.equal(res.status, 202);

  const window = { since: new Date(now - 3_600_000), until: new Date(now + 60_000) };
  const stats = await listToolCallStats(PROJECT_ID, window);
  assert.deepEqual(
    stats.map((s) => [s.toolId, s.calls, s.errors]),
    [
      ["get_order", 5, 2],
      ["get_span", 1, 0],
    ],
  );
  await client.close();
});
