import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { ModelPricingIngestDeps } from "@/lib/ingest/otlp/batch-prices";
import { type PersistSpansResult, persistDecodedSpans } from "@/lib/ingest/otlp/ingest-spans";
import { handleLogsRequest } from "@/lib/ingest/otlp/logs-route-handler";
import {
  insertEventsWithMetrics,
  insertOtelLogs,
  insertOtelSpans,
} from "@/lib/ingest/otlp/queries";
import {
  createGenAiLogStore,
  type GenAiLogStore,
} from "@/lib/ingest/otlp/semconv/gen-ai-log-store";
import type { DecodedSpan } from "@/lib/ingest/otlp/types";
import { chTestRows, clearTraceTables } from "@/lib/platform/clickhouse/test-rows";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import type { ApiKey } from "@/lib/platform/projects/schema";

/**
 * Content sent as `gen_ai` log records
 * joins its model call whichever of the two exports is stored first.
 */

const ORGANIZATION_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const TRACE_ID = "0123456789abcdef0123456789abcdef";
const SPAN_ID = "0123456789abcdef";
const INPUT =
  '[{"role":"user","parts":[{"type":"text","content":"What is the weather in Rome?"}]}]';
const OUTPUT =
  '[{"role":"assistant","parts":[{"type":"text","content":"Sunny, 24 C."}],"finish_reason":"stop"}]';

type Db = ReturnType<typeof drizzle<typeof schema>>;

const DETAILS = [
  {
    timeUnixNano: "1750000001000000000",
    eventName: "gen_ai.client.inference.operation.details",
    traceId: TRACE_ID,
    spanId: SPAN_ID,
    attributes: [
      { key: "gen_ai.operation.name", value: { stringValue: "chat" } },
      { key: "gen_ai.input.messages", value: { stringValue: INPUT } },
      { key: "gen_ai.output.messages", value: { stringValue: OUTPUT } },
      {
        key: "gen_ai.system_instructions",
        value: { stringValue: '[{"type":"text","content":"Be brief."}]' },
      },
    ],
  },
];

const PER_MESSAGE = [
  {
    timeUnixNano: "1750000000100000000",
    eventName: "gen_ai.user.message",
    traceId: TRACE_ID,
    spanId: SPAN_ID,
    body: {
      kvlistValue: {
        values: [{ key: "content", value: { stringValue: "What is the weather in Rome?" } }],
      },
    },
  },
  {
    timeUnixNano: "1750000000900000000",
    eventName: "gen_ai.choice",
    traceId: TRACE_ID,
    spanId: SPAN_ID,
    body: {
      kvlistValue: {
        values: [
          { key: "finish_reason", value: { stringValue: "stop" } },
          {
            key: "message",
            value: {
              kvlistValue: {
                values: [
                  { key: "role", value: { stringValue: "assistant" } },
                  { key: "content", value: { stringValue: "Sunny, 24 C." } },
                ],
              },
            },
          },
        ],
      },
    },
  },
];

for (const [label, records] of [
  ["details record", DETAILS],
  ["per-message records", PER_MESSAGE],
] as const) {
  test(`${label}: logs first and spans first give the same events row`, async () => {
    const logsFirst = await setup();
    assert.equal((await sendLogs(logsFirst.db, records)).status, 202);
    await persistSpan(logsFirst.db);
    const fromLogsFirst = await storedCall(logsFirst.client);

    const spansFirst = await setup();
    await persistSpan(spansFirst.db);
    const withoutContent = await storedCall(spansFirst.client);
    assert.equal((await sendLogs(spansFirst.db, records)).status, 202);
    const fromSpansFirst = await storedCall(spansFirst.client);

    assert.notDeepEqual(withoutContent, fromSpansFirst, "the logs restate the stored call");
    assert.deepEqual(fromSpansFirst, fromLogsFirst);
    const messages = (
      fromLogsFirst.event.payload as { messages: Array<{ role: string; content: unknown }> }
    ).messages;
    assert.deepEqual(
      messages.map((message) => [message.role, message.content]),
      [
        ["user", [{ type: "text", text: "What is the weather in Rome?" }]],
        ["assistant", [{ type: "text", text: "Sunny, 24 C." }]],
      ],
    );
    await logsFirst.client.close();
    await spansFirst.client.close();
  });
}

test("spans first: a retried log export restates the same row once", async () => {
  const { client, db } = await setup();
  await persistSpan(db);
  await sendLogs(db, DETAILS);
  const first = await storedCall(client);
  await sendLogs(db, DETAILS);

  assert.deepEqual(await storedCall(client), first);
  const counts = await client.query<{ events: number; metrics: number }>(
    "select (select count(*)::int from events) as events, (select count(*)::int from event_metrics) as metrics",
  );
  assert.deepEqual(counts.rows, [{ events: 1, metrics: 1 }]);
  await client.close();
});

test("logs with no stored call yet restate nothing and insert no events row", async () => {
  const { client, db } = await setup();
  assert.equal((await sendLogs(db, DETAILS)).status, 202);

  const counts = await client.query<{ events: number }>(
    "select count(*)::int as events from events",
  );
  const [logs] = await chTestRows<{ logs: number }>(
    "SELECT toInt32(count()) AS logs FROM logs FINAL",
  );
  assert.deepEqual([{ ...counts.rows[0], logs: Number(logs?.logs) }], [{ events: 0, logs: 1 }]);
  await client.close();
});

test("a span batch and a log export that arrive together join", async () => {
  const expected = await setup();
  await sendLogs(expected.db, DETAILS);
  await persistSpan(expected.db);

  const { client, db } = await setup();
  const store = createGenAiLogStore(() => db as never);
  let raced = false;
  await persistSpan(db, {
    genAiLogs: {
      ...store,
      // The span batch reads no logs; the log export lands before the span is stored.
      findLogs: async (projectId, keys) => {
        const found = await store.findLogs(projectId, keys);
        if (!raced) {
          raced = true;
          assert.equal((await sendLogs(db, DETAILS)).status, 202);
        }
        return found;
      },
    },
  });

  assert.deepEqual(await storedCall(client), await storedCall(expected.client));
  await expected.client.close();
  await client.close();
});

test("spans first: a log record does not overwrite content the span carried", async () => {
  const { client, db } = await setup();
  await persistSpan(db, {
    attributes: { "gen_ai.input.messages": INPUT, "gen_ai.output.messages": OUTPUT },
  });
  const fromSpan = await storedCall(client);
  assert.equal((await sendLogs(db, [PER_MESSAGE[1]])).status, 202);

  assert.deepEqual(await storedCall(client), fromSpan);
  await client.close();
});

test("two log exports for one call: the older restate does not win", async () => {
  const expected = await setup();
  await persistSpan(expected.db);
  await sendLogs(expected.db, PER_MESSAGE);

  const { client, db } = await setup();
  await persistSpan(db);
  const store = createGenAiLogStore(() => db as never);
  // The first export reads only its own record, then the second export
  // lands and restates before the first one writes.
  await sendLogs(db, [PER_MESSAGE[0]], {
    ...store,
    restateCalls: async (projectId, rows) => {
      assert.equal((await sendLogs(db, [PER_MESSAGE[1]])).status, 202);
      return store.restateCalls(projectId, rows);
    },
  });

  assert.deepEqual(await storedCall(client), await storedCall(expected.client));
  await expected.client.close();
  await client.close();
});

test("spans first: the restated call keeps the project's price (RC-482)", async () => {
  const { client, db } = await setup();
  // The project's own gpt-4o price prices the dated id: (120 + 8) * $1,000 per 1M.
  const modelPricing = {
    loadOverrides: async () => ({ "gpt-4o": { input: 1_000, output: 1_000 } }),
  };
  await persistSpan(db, { modelPricing });
  assert.equal((await storedCall(client)).event.cost_usd, "0.128000");
  await sendLogs(db, DETAILS, undefined, modelPricing);
  const restated = await storedCall(client);
  assert.equal(restated.event.cost_usd, "0.128000");
  assert.equal(restated.metric.cost_usd, "0.128000");
  await client.close();
});

test("spans first, the price read fails at the restate: the call is restated and keeps its stored cost (RC-482)", async () => {
  const { client, db } = await setup();
  await persistSpan(db, {
    modelPricing: { loadOverrides: async () => ({ "gpt-4o": { input: 1_000, output: 1_000 } }) },
  });
  const before = await storedCall(client);
  assert.equal(before.event.cost_usd, "0.128000");

  const unreadable = {
    loadOverrides: async (): Promise<Record<string, never>> => {
      throw new Error("db down");
    },
  };
  const captured: unknown[] = [];
  assert.equal((await sendLogs(db, DETAILS, undefined, unreadable, captured)).status, 202);

  const restated = await storedCall(client);
  assert.notDeepEqual(restated.event.payload, before.event.payload, "the call is restated");
  assert.equal(restated.event.cost_usd, "0.128000");
  assert.equal(restated.metric.cost_usd, "0.128000");
  // The failed read is reported, as ingest reports its own.
  assert.deepEqual(
    captured.map((error) => (error as Error).message),
    ["db down"],
  );
  await client.close();
});

test("logs first, the first log lookup times out: the batch restates the call with the logs at its end", async () => {
  const expected = await setup();
  await sendLogs(expected.db, DETAILS);
  await persistSpan(expected.db);

  const { client, db } = await setup();
  await sendLogs(db, DETAILS);
  const store = createGenAiLogStore(() => db as never);
  let lookups = 0;
  const failures: string[] = [];
  const result = await persistSpan(db, {
    genAiLogs: {
      ...store,
      findLogs: async (projectId, keys) => {
        lookups += 1;
        if (lookups === 1) throw new Error("Timeout error.");
        return store.findLogs(projectId, keys);
      },
    },
    failures,
  });

  assert.equal(result.ok, true);
  assert.deepEqual(failures, ["gen_ai log lookup failed"]);
  assert.deepEqual(await storedCall(client), await storedCall(expected.client));
  await expected.client.close();
  await client.close();
});

test("logs first, every log lookup times out: a redelivered batch fails so that it is sent again", async () => {
  const { client, db } = await setup();
  await sendLogs(db, DETAILS);
  const failures: string[] = [];
  const result = await persistSpan(db, {
    genAiLogs: { ...createGenAiLogStore(() => db as never), findLogs: timesOut },
    redelivers: true,
    failures,
  });

  assert.deepEqual(result, { ok: false, stage: "derived" });
  assert.deepEqual(failures, ["gen_ai log lookup failed", "gen_ai log rejoin failed"]);
  await client.close();
});

test("logs first, every log lookup times out on a live request: the batch is stored without the logs (fail open)", async () => {
  const { client, db } = await setup();
  await sendLogs(db, DETAILS);
  const result = await persistSpan(db, {
    genAiLogs: { ...createGenAiLogStore(() => db as never), findLogs: timesOut },
    failures: [],
  });

  assert.equal(result.ok, true);
  await client.close();
});

test("logs first: the redelivery of a batch whose lookups timed out restates the stored call", async () => {
  const expected = await setup();
  await sendLogs(expected.db, DETAILS);
  await persistSpan(expected.db);

  const { client, db } = await setup();
  await sendLogs(db, DETAILS);
  const store = createGenAiLogStore(() => db as never);
  await persistSpan(db, {
    genAiLogs: { ...store, findLogs: timesOut },
    redelivers: true,
    failures: [],
  });
  const second = await persistSpan(db, { genAiLogs: store, redelivers: true });

  assert.equal(second.ok, true);
  assert.deepEqual(await storedCall(client), await storedCall(expected.client));
  await client.close();
  await expected.client.close();
});

test("the span batch reads the logs of the days around its spans only", async () => {
  const { client, db } = await setup();
  // A record stamped two days before its span: outside the window the batch reads.
  await sendLogs(db, [{ ...DETAILS[0], timeUnixNano: "1749827200000000000" }]);
  const store = createGenAiLogStore(() => db as never);
  const windows: unknown[] = [];
  await persistSpan(db, {
    genAiLogs: {
      ...store,
      findLogs: async (projectId, keys, window) => {
        windows.push(window);
        return store.findLogs(projectId, keys, window);
      },
    },
  });

  const day = 86_400_000;
  const window = { from: new Date(1_750_000_000_000 - day), to: new Date(1_750_000_001_250 + day) };
  assert.deepEqual(windows, [window, window]);
  const { event } = await storedCall(client);
  assert.ok(!JSON.stringify(event.payload).includes("Rome"), "the record is not read");
  await client.close();
});

test("a log export reads the spans of the days around its records only", async () => {
  const { client, db } = await setup();
  await persistSpan(db);
  const before = await storedCall(client);
  const store = createGenAiLogStore(() => db as never);
  const windows: unknown[] = [];
  // A record stamped two days after its span: its span is outside the window the export reads.
  const late = { ...DETAILS[0], timeUnixNano: "1750172801000000000" };
  await sendLogs(db, [late], {
    ...store,
    findSpans: async (projectId, traceIds, window) => {
      windows.push(window);
      return store.findSpans(projectId, traceIds, window);
    },
  });

  const day = 86_400_000;
  assert.deepEqual(windows, [
    { from: new Date(1_750_172_801_000 - day), to: new Date(1_750_172_801_000 + day) },
  ]);
  assert.deepEqual(await storedCall(client), before, "the span is not read: nothing is restated");
  await client.close();
});

async function timesOut(): Promise<never> {
  throw new Error("Timeout error.");
}

async function setup(): Promise<{ client: PGlite; db: Db }> {
  // The spans and the logs are stored in ClickHouse: every test starts with empty tables.
  await clearTraceTables();
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORGANIZATION_ID}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${PROJECT_ID}', '${ORGANIZATION_ID}', 'Agent', 'agent');
  `);
  return { client, db: drizzle(client, { schema }) };
}

/** A gzipped OTLP/JSON log export, as the OpenTelemetry Collector sends it. */
async function sendLogs(
  db: Db,
  logRecords: readonly unknown[],
  store: GenAiLogStore = createGenAiLogStore(() => db as never),
  modelPricing?: ModelPricingIngestDeps,
  captured?: unknown[],
): Promise<Response> {
  const body = JSON.stringify({
    resourceLogs: [
      {
        resource: {
          attributes: [{ key: "service.name", value: { stringValue: "weather-agent" } }],
        },
        scopeLogs: [{ scope: { name: "opentelemetry.instrumentation.openai" }, logRecords }],
      },
    ],
  });
  return handleLogsRequest(
    new Request("http://localhost/v1/logs", {
      method: "POST",
      headers: {
        Authorization: "Bearer rtl_test",
        "Content-Type": "application/json",
        "Content-Encoding": "gzip",
      },
      body: gzipSync(body),
    }),
    {
      scope: "ingest:logs",
      isDbConfigured: () => true,
      hashApiKey: (key) => key,
      findActiveApiKeyByHash: async () =>
        ({ id: "key-1", projectId: PROJECT_ID, scopes: ["*"], rateLimitPerMinute: null }) as ApiKey,
      touchApiKey: async () => {},
      insertOtelLogs: (projectId, rows) => insertOtelLogs(projectId, rows, db as never),
      logError: (message, error) => {
        throw error instanceof Error ? error : new Error(message);
      },
      logWarn: () => {},
      // Owned: failures go to the telemetry port's reporter (upstream reads its vendor client).
      ...(captured
        ? {
            reportServerException: (error: unknown) => {
              captured.push(error);
            },
          }
        : {}),
      genAiLogJoin: { store, ...(modelPricing ? { modelPricing } : {}) },
    },
  );
}

/**
 * Stores one model call span. Without `failures`, a logged failure throws and the batch must be
 * stored; with it, each logged failure's message is pushed and the result is returned as it is.
 */
async function persistSpan(
  db: Db,
  {
    attributes = {},
    genAiLogs = createGenAiLogStore(() => db as never),
    modelPricing,
    redelivers,
    failures,
  }: {
    attributes?: DecodedSpan["attributes"];
    genAiLogs?: GenAiLogStore;
    modelPricing?: ModelPricingIngestDeps;
    redelivers?: boolean;
    failures?: string[];
  } = {},
): Promise<PersistSpansResult> {
  const span: DecodedSpan = {
    traceId: TRACE_ID,
    spanId: SPAN_ID,
    parentSpanId: null,
    name: "chat gpt-4o",
    kind: 3,
    startUnixMs: 1_750_000_000_000,
    endUnixMs: 1_750_000_001_250,
    attributes: {
      "gen_ai.operation.name": "chat",
      "gen_ai.provider.name": "openai",
      "gen_ai.request.model": "gpt-4o",
      "gen_ai.response.model": "gpt-4o-2024-08-06",
      "gen_ai.response.id": "chatcmpl-1",
      "gen_ai.usage.input_tokens": 120,
      "gen_ai.usage.output_tokens": 8,
      "gen_ai.response.finish_reasons": ["stop"],
      ...attributes,
    },
    events: [],
    statusCode: 1,
    resourceAttributes: { "service.name": "weather-agent" },
    scopeName: "opentelemetry.instrumentation.openai",
  };
  const result = await persistDecodedSpans(
    [span],
    { projectId: PROJECT_ID, organization: null, endpoint: "/v1/traces", redelivers },
    {
      insertEventsWithMetrics: (projectId, rows) =>
        insertEventsWithMetrics(projectId, rows, db as never),
      insertTraceEvents: async () => ({ accepted: 0 }),
      insertOtelSpans: (projectId, rows) => insertOtelSpans(projectId, rows, db as never),
      genAiLogs,
      agentSpanDedupe: { findTracesWithModelCalls: async () => new Set() },
      ...(modelPricing ? { modelPricing } : {}),
      logError: (message, error) => {
        if (!failures) throw error instanceof Error ? error : new Error(message);
        failures.push(message);
      },
      captureFailure: (error) => {
        if (!failures) throw error;
      },
    },
  );
  if (!failures) assert.equal(result.ok, true);
  return result;
}

/** The stored call, less its generated ids and receipt time. */
async function storedCall(client: PGlite) {
  const event = await client.query<Record<string, unknown>>(`
    select occurred_at, provider, model, stream, finish_reason, latency_ms, input_tokens, output_tokens,
           cached_tokens, reasoning_tokens, cost_usd, payload, dedupe_hash, categorizer_version, trace_id, span_id
      from events`);
  const metric = await client.query<Record<string, unknown>>(`
    select event_time, tokens_by_category, splits, tools_by_name, tools_total_count, tools_used_count,
           input_tokens, output_tokens, cost_usd, latency_ms, categorizer_version
      from event_metrics`);
  assert.equal(event.rows.length, 1);
  assert.equal(metric.rows.length, 1);
  return { event: event.rows[0], metric: metric.rows[0] };
}
