import assert from "node:assert/strict";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { findTracesWithModelCalls, insertOtelSpans } from "@/lib/ingest/otlp/queries";
import type { NewOtelSpan } from "@/lib/ingest/otlp/schema";
import { toOtelSpanRows } from "@/lib/ingest/otlp/span-rows";
import type { DecodedSpan } from "@/lib/ingest/otlp/types";
import { fromChDateTime } from "@/lib/platform/clickhouse/read-sql";
import { chTestCommand, chTestRows, clearTraceTables } from "@/lib/platform/clickhouse/test-rows";
import { resetConfigForTests } from "@/config";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";

const ORGANIZATION_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";

type Db = NonNullable<Parameters<typeof insertOtelSpans>[2]>;
type LoggedQuery = { query: string; params: unknown[] };

async function setup(queryLog?: LoggedQuery[]): Promise<{ client: PGlite; db: Db }> {
  await clearTraceTables();
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug)
    values ('${ORGANIZATION_ID}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug)
    values ('${PROJECT_ID}', '${ORGANIZATION_ID}', 'Agent', 'agent');
  `);
  const db = queryLog
    ? drizzle(client, {
        schema,
        logger: {
          logQuery(query, params) {
            queryLog.push({ query, params });
          },
        },
      })
    : drizzle(client, { schema });
  return { client, db: db as unknown as Db };
}

function span(overrides: Partial<NewOtelSpan> = {}): NewOtelSpan {
  return {
    id: "aaaaaaaa-aaaa-8aaa-8aaa-aaaaaaaaaaaa",
    projectId: PROJECT_ID,
    traceId: "0123456789abcdef0123456789abcdef",
    spanId: "0123456789abcdef",
    parentSpanId: null,
    name: "agent.run",
    kind: 1,
    spanClass: "other",
    startedAt: new Date("2026-07-29T12:00:00.000Z"),
    endedAt: new Date("2026-07-29T12:00:01.000Z"),
    durationMs: 1_000,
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

test("otel ingest tables use fixed-threshold planner maintenance", async () => {
  const { client } = await setup();

  const result = await client.query<{
    relname: string;
    reloptions: string[];
  }>(`
    select relname, reloptions
      from pg_class
     where relname in ('otel_logs', 'otel_spans', 'otel_trace_summaries')
     order by relname
  `);

  assert.deepEqual(result.rows, [
    {
      relname: "otel_logs",
      reloptions: [
        "autovacuum_analyze_scale_factor=0.0",
        "autovacuum_analyze_threshold=1000",
        "autovacuum_vacuum_scale_factor=0.05",
      ],
    },
    {
      relname: "otel_spans",
      reloptions: [
        "autovacuum_analyze_scale_factor=0.0",
        "autovacuum_analyze_threshold=1000",
        "autovacuum_vacuum_scale_factor=0.05",
      ],
    },
    {
      relname: "otel_trace_summaries",
      reloptions: [
        "autovacuum_analyze_scale_factor=0.0",
        "autovacuum_analyze_threshold=1000",
        "autovacuum_vacuum_scale_factor=0.05",
      ],
    },
  ]);
});

test("mapped decoded spans persist promoted GenAI and experiment columns", async () => {
  const { db } = await setup();
  const decoded: DecodedSpan = {
    traceId: "0123456789abcdef0123456789abcdef",
    spanId: "0123456789abcdef",
    parentSpanId: null,
    name: "chat gpt-5.5",
    kind: 3,
    startUnixMs: Date.parse("2026-07-29T12:00:00.000Z"),
    endUnixMs: Date.parse("2026-07-29T12:00:01.000Z"),
    statusCode: 1,
    scopeName: "fixture",
    resourceAttributes: { "service.name": "fixture-agent" },
    events: [],
    attributes: {
      "gen_ai.operation.name": "chat",
      "gen_ai.provider.name": "openai",
      "gen_ai.response.model": "gpt-5.5",
      "gen_ai.usage.input_tokens": 1_000,
      "gen_ai.usage.output_tokens": 200,
      "gen_ai.usage.cache_read.input_tokens": 400,
      "ratel.experiment.id": "search-ranking-v2",
      "ratel.experiment.arm": "candidate",
      "ratel.experiment.role": "shadow",
      "ratel.experiment.iteration": 4,
    },
  };

  assert.deepEqual(await insertOtelSpans(PROJECT_ID, toOtelSpanRows(PROJECT_ID, [decoded]), db), {
    accepted: 1,
  });

  const rows = (
    await chTestRows<{ experiment_attrs: string }>(`
      SELECT project_id, span_class, operation_name, provider_name, model,
             toInt32(input_tokens) AS input_tokens, toInt32(output_tokens) AS output_tokens,
             toInt32(cached_tokens) AS cached_tokens, toString(cost_usd) AS cost_usd,
             experiment_name, experiment_arm, experiment_role, experiment_attrs
        FROM spans FINAL
    `)
  ).map((row) => ({ ...row, experiment_attrs: JSON.parse(row.experiment_attrs) }));

  assert.deepEqual(rows, [
    {
      project_id: PROJECT_ID,
      span_class: "llm_call",
      operation_name: "chat",
      provider_name: "openai",
      model: "gpt-5.5",
      input_tokens: 1_000,
      output_tokens: 200,
      cached_tokens: 400,
      cost_usd: "0.0092",
      experiment_name: "search-ranking-v2",
      experiment_arm: "candidate",
      experiment_role: "shadow",
      experiment_attrs: {
        "ratel.experiment.id": "search-ranking-v2",
        "ratel.experiment.arm": "candidate",
        "ratel.experiment.role": "shadow",
        "ratel.experiment.iteration": 4,
      },
    },
  ]);
});

test("replaying a span batch is idempotent", async () => {
  const { db } = await setup();
  const rows = [
    span(),
    span({
      id: "bbbbbbbb-bbbb-8bbb-8bbb-bbbbbbbbbbbb",
      spanId: "fedcba9876543210",
      parentSpanId: "0123456789abcdef",
      name: "tool.call",
      spanClass: "tool",
    }),
  ];

  assert.deepEqual(await insertOtelSpans(PROJECT_ID, rows, db), {
    accepted: 2,
  });
  assert.deepEqual(await insertOtelSpans(PROJECT_ID, rows, db), {
    accepted: 0,
  });
});

// The Postgres write of the spans, still there next to ClickHouse's until the writers go: these two
// run with the setting `telemetry.clickhouse.only` off.
test("a 1001-span export is split into statements of at most 500 rows", () =>
  withPostgresWrites(async () => {
  const queryLog: LoggedQuery[] = [];
  const { db } = await setup(queryLog);
  const rows = Array.from({ length: 1_001 }, (_, i) =>
    span({
      id: `00000000-0000-8000-8000-${i.toString(16).padStart(12, "0")}`,
      spanId: i.toString(16).padStart(16, "0"),
    }),
  );

  assert.deepEqual(await insertOtelSpans(PROJECT_ID, rows, db), {
    accepted: 1_001,
  });

  const inserts = queryLog.filter(({ query }) => query.startsWith('insert into "otel_spans"'));
  assert.deepEqual(
    inserts.map(({ query }) => insertedRowCount(query)),
    [500, 500, 1],
  );
}));

test("a failed later chunk rolls back earlier span inserts", () =>
  withPostgresWrites(async () => {
  const { client, db } = await setup();
  const rows = Array.from({ length: 501 }, (_, i) =>
    span({
      id:
        i === 500 ? "invalid-uuid" : `00000000-0000-8000-8000-${i.toString(16).padStart(12, "0")}`,
      spanId: i.toString(16).padStart(16, "0"),
    }),
  );

  await assert.rejects(insertOtelSpans(PROJECT_ID, rows, db));

  const result = await client.query<{ count: number }>(
    "select count(*)::int as count from otel_spans",
  );
  assert.equal(result.rows[0]?.count, 0);
  assert.equal(await countRows(), 0);
}));

/** Runs the work with ClickHouse not the only store: the spans are written to Postgres too. */
async function withPostgresWrites<T>(work: () => Promise<T>): Promise<T> {
  const before = process.env.CLICKHOUSE_ONLY;
  delete process.env.CLICKHOUSE_ONLY;
  resetConfigForTests();
  try {
    return await work();
  } finally {
    if (before !== undefined) process.env.CLICKHOUSE_ONLY = before;
    resetConfigForTests();
  }
}

function insertedRowCount(query: string): number {
  const valuesStart = query.indexOf(" values ");
  const conflictStart = query.indexOf(" on conflict", valuesStart);
  assert.notEqual(valuesStart, -1, "insert has a values clause");
  assert.notEqual(conflictStart, -1, "insert has an on conflict clause");
  const values = query.slice(valuesStart + " values ".length, conflictStart);
  return (values.match(/\), \(/g)?.length ?? 0) + 1;
}

test("findTracesWithModelCalls returns only traces with a stored non-agent, non-embeddings llm_call", async () => {
  const { db } = await setup();
  const chatTrace = "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1";
  const agentOnlyTrace = "e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1";
  const toolTrace = "b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1";
  const embeddingsTrace = "c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1";
  await insertOtelSpans(
    PROJECT_ID,
    [
      span({ traceId: chatTrace, spanClass: "llm_call", operationName: "chat" }),
      span({
        id: "bbbbbbbb-bbbb-8bbb-8bbb-bbbbbbbbbbbb",
        traceId: agentOnlyTrace,
        spanClass: "llm_call",
        operationName: "invoke_agent",
      }),
      span({ id: "cccccccc-cccc-8ccc-8ccc-cccccccccccc", traceId: toolTrace, spanClass: "tool" }),
      span({
        id: "dddddddd-dddd-8ddd-8ddd-dddddddddddd",
        traceId: embeddingsTrace,
        spanClass: "llm_call",
        operationName: "embeddings",
      }),
    ],
    db,
  );

  const readDb = db as unknown as NonNullable<Parameters<typeof findTracesWithModelCalls>[2]>;
  const found = await findTracesWithModelCalls(
    PROJECT_ID,
    [chatTrace, agentOnlyTrace, toolTrace, embeddingsTrace, "ffffffffffffffffffffffffffffffff"],
    readDb,
  );
  assert.deepEqual([...found], [chatTrace]);
  assert.deepEqual(
    [
      ...(await findTracesWithModelCalls(
        "33333333-3333-4333-8333-333333333333",
        [chatTrace],
        readDb,
      )),
    ],
    [],
  );
});

test("live ingest keeps the stored span on conflict: a retried export changes nothing", async () => {
  const { db } = await setup();
  await insertOtelSpans(PROJECT_ID, [span()], db);
  const before = await chTestRows<{ received_at: string }>(`SELECT received_at FROM spans FINAL`);

  const retried = await insertOtelSpans(
    PROJECT_ID,
    [
      span({
        spanClass: "tool",
        operationName: "execute_tool",
        attributes: { "ratel.tool.inferred": true },
      }),
    ],
    db,
  );

  assert.deepEqual(retried, { accepted: 0 });
  const rows = await chTestRows<{
    span_class: string;
    operation_name: string | null;
    attributes_json: string;
    received_at: string;
  }>(`SELECT span_class, operation_name, attributes_json, received_at FROM spans FINAL`);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].span_class, "other");
  assert.equal(rows[0].operation_name, null);
  assert.deepEqual(JSON.parse(rows[0].attributes_json), {});
  assert.equal(rows[0].received_at, before[0].received_at);
});

test("an import rewrite updates every decoded column of a stored span and counts it as updated, not accepted", async () => {
  const { db } = await setup();
  await insertOtelSpans(PROJECT_ID, [span()], db);
  await chTestCommand(`INSERT INTO spans
    SELECT * REPLACE (received_at - INTERVAL 1 DAY AS received_at, version + 1 AS version)
    FROM spans FINAL`);

  const rewritten = await insertOtelSpans(
    PROJECT_ID,
    [
      span({
        name: "kb.search",
        spanClass: "tool",
        operationName: "execute_tool",
        parentSpanId: "1111111111111111",
        statusCode: 2,
        durationMs: 400,
        model: "m",
        inputTokens: 7,
        costUsd: "0.010000",
        attributes: { "ratel.tool.inferred": true },
      }),
      span({ id: "cccccccc-cccc-8ccc-8ccc-cccccccccccc", spanId: "aaaaaaaaaaaaaaaa" }),
    ],
    db,
    { onConflict: "update" },
  );

  assert.deepEqual(rewritten, { accepted: 1, updated: 1 });
  const [row] = await chTestRows<Record<string, unknown> & { attributes_json: string }>(
    `SELECT name, span_class, operation_name, parent_span_id, toInt32(status_code) AS status_code,
       duration_ms, model, toInt32(input_tokens) AS input_tokens, toString(cost_usd) AS cost_usd,
       attributes_json, received_at > now64(6) - INTERVAL 1 MINUTE AS received_now
     FROM spans FINAL WHERE id = 'aaaaaaaa-aaaa-8aaa-8aaa-aaaaaaaaaaaa'`,
  );
  const { attributes_json, ...stored } = row;
  assert.deepEqual({ ...stored, attributes: JSON.parse(attributes_json), received_now: row.received_now === 1 }, {
    name: "kb.search",
    span_class: "tool",
    operation_name: "execute_tool",
    parent_span_id: "1111111111111111",
    status_code: 2,
    duration_ms: 400,
    model: "m",
    input_tokens: 7,
    cost_usd: "0.01",
    attributes: { "ratel.tool.inferred": true },
    // A newer receipt time: the trace summary sweep recomputes the trace.
    received_now: true,
  });
  assert.equal(await countRows(), 2);
});

test("a span whose text holds a NUL or half of a surrogate pair is stored without it", async () => {
  const { db } = await setup();
  // A text cut in the middle of an emoji keeps one half of the pair.
  const halfPair = "\ud83d";

  const stored = await insertOtelSpans(
    PROJECT_ID,
    [
      span({
        name: "agent\0.run",
        serviceName: `fixture${halfPair}`,
        attributes: {
          "gen_ai.prompt": `hello ${halfPair}`,
          "key\0": "nul\0inside",
          nested: { list: [`cut ${halfPair}`, "whole \ud83d\ude00"] },
        },
        experimentAttrs: { note: `a${halfPair}b` },
      }),
    ],
    db,
  );

  assert.deepEqual(stored, { accepted: 1 });
  const rows = await chTestRows<{
    name: string;
    service_name: string;
    attributes_json: string;
    experiment_attrs: string;
    started_at: string;
  }>(`SELECT name, service_name, attributes_json, experiment_attrs, started_at FROM spans FINAL`);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, "agent.run");
  assert.equal(rows[0].service_name, "fixture\ufffd");
  assert.deepEqual(JSON.parse(rows[0].attributes_json), {
    "gen_ai.prompt": "hello \ufffd",
    key: "nulinside",
    nested: { list: ["cut \ufffd", "whole \ud83d\ude00"] },
  });
  assert.deepEqual(JSON.parse(rows[0].experiment_attrs), { note: "a\ufffdb" });
  // A date is not text: it is stored as it was given.
  assert.deepEqual(fromChDateTime(rows[0].started_at), new Date("2026-07-29T12:00:00.000Z"));
});

/** How many spans are stored (in ClickHouse). */
async function countRows(): Promise<number> {
  const [row] = await chTestRows<{ n: number }>(`SELECT toInt32(count()) AS n FROM spans FINAL`);
  return row.n;
}
