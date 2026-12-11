import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { emptyRange, removeRange } from "@/ingest-replay";
import { insertEventsWithMetrics } from "@/lib/ingest/otlp/queries";
import { createGenAiLogStore } from "@/lib/ingest/otlp/semconv/gen-ai-log-store";
import { parseTraceEvents } from "@/lib/ingest/trace-events/parse";
import { insertTraceEvents } from "@/lib/ingest/trace-events/queries";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { writeTaskPlacement } from "@/lib/readings/trace-signals/workflows/place-queries";
import {
  CLICKHOUSE_SKIP,
  createTestClickHouse,
  setClickHouseForWrites,
  type TestClickHouse,
} from "./test-support";
import { selectRows } from "./write";

/**
 * The three tables RQL joins (ADR-0025): model calls, tool calls and task lists, written through
 * their write sites to Postgres (PGlite) and at once to ClickHouse, also after a change in place
 * and a delete. Against `TEST_CLICKHOUSE_URL`; without it, nothing runs here.
 */

const ORG = "22222222-2222-4222-8222-222222222222";
const P = "11111111-1111-4111-8111-111111111111";
type Db = ReturnType<typeof getDb>;

let ch: TestClickHouse;
let restore: () => Promise<void>;

before(async () => {
  if (CLICKHOUSE_SKIP) return;
  ch = await createTestClickHouse();
  restore = await setClickHouseForWrites(ch.settings);
});

after(async () => {
  if (CLICKHOUSE_SKIP) return;
  await restore();
  await ch.drop();
});

test("model calls follow their events: stored, restated, and removed by a replay", {
  skip: CLICKHOUSE_SKIP,
}, async () => {
  const db = await setup();
  await insertEventsWithMetrics(P, [modelCall("h1", "t1", 100), modelCall("h2", "t2", 200)], db);
  await assertSame(db, "model_calls", 2);

  // A restate in place by the gen-ai log store: the call's new figures.
  const restated = modelCall("h2", "t2", 200);
  restated.event.model = "gpt-5";
  restated.event.costUsd = "0.500000";
  restated.metric.costUsd = "0.500000";
  assert.equal(await createGenAiLogStore(() => db).restateCalls(P, [restated]), 1);
  await assertSame(db, "model_calls", 2);

  // The replay of a trace removes its calls.
  const range = emptyRange();
  range.traceIds.set(P, new Set(["t1"]));
  await removeRange(db as never, range);
  await assertSame(db, "model_calls", 1);
});

test("tool calls follow consolidation: stored, superseded by the SDK's own, and errors", {
  skip: CLICKHOUSE_SKIP,
}, async () => {
  const db = await setup();
  // A tool call derived from an OTel span, then the SDK's own report of the same call.
  await ingest(db, "otlp", [invoke("invoke_end", "e-1", "search", { trace_id: "t1" })]);
  await ingest(db, "runtime", [
    invoke("invoke_error", "e-2", "fetch", { error: "timeout" }),
    {
      v: 2,
      ts: 1_790_000_000_500,
      session_id: "s",
      source_id: "w",
      event_id: "e-3",
      type: "search",
      query: "q",
      hits: [],
    },
  ]);
  await assertSame(db, "tool_calls", 2);

  // The SDK's event supersedes the OTel row of the same event id: a delete in Postgres.
  await ingest(db, "runtime", [
    invoke("invoke_end", "e-1", "search", { trace_id: "t1", took_ms: 7 }),
  ]);
  await assertSame(db, "tool_calls", 2);
  const sources = await chRows(`SELECT source FROM tool_calls FINAL ORDER BY source`);
  assert.deepEqual(
    sources.map((row) => row.source),
    ["sdk", "sdk"],
  );
});

test("a trace's task list follows its turns: placed, moved to another task, cleared", {
  skip: CLICKHOUSE_SKIP,
}, async () => {
  const db = await setup();
  const turn = "00000000-0000-8000-8000-0000000000a1";
  await db.execute(sql`insert into trace_turns (id, project_id, session_id, turn_key, turn_source,
      lane, status, started_at, ended_at, last_received_at)
    values (${turn}::uuid, ${P}::uuid, 's1', 'otlp:t9', 'otlp', 'otlp', 'closed', now(), now(), now())`);
  const window = { start: new Date(Date.UTC(2000, 0, 1)), end: new Date(Date.UTC(2100, 0, 1)) };
  const place = (task: string | null) =>
    writeTaskPlacement(P, { window, placement: new Map([[turn, task]]) }, db);

  await place("checkout");
  await assertSame(db, "trace_tasks", 1);
  await place("refund");
  await assertSame(db, "trace_tasks", 1);
  await place(null);
  await assertSame(db, "trace_tasks", 0);
});

const COMPARED: Record<string, { pg: string; ch: string }> = {
  model_calls: {
    pg: `select e.id::text as k, coalesce(e.model, '') as a,
        coalesce(m.cost_usd, e.cost_usd)::numeric(18, 6)::text as b,
        coalesce((m.tokens_by_category ->> 'history')::float8, 0)::text as c
      from events e left join event_metrics m on m.event_id = e.id where e.project_id = '${P}'`,
    ch: `SELECT id AS k, ifNull(model, '') AS a, toString(cost_usd) AS b, toString(history_tokens) AS c
      FROM model_calls FINAL WHERE project_id = '${P}'`,
  },
  tool_calls: {
    pg: `select id::text as k, tool_id as a, case type when 'invoke_error' then 'error' else 'ok' end as b,
        case when ingest_source = 'runtime' then 'sdk' else 'otlp' end as c
      from trace_events where project_id = '${P}' and type in ('invoke_end', 'invoke_error')
        and tool_id is not null`,
    ch: `SELECT id AS k, tool AS a, status AS b, source AS c FROM tool_calls FINAL
      WHERE project_id = '${P}'`,
  },
  trace_tasks: {
    pg: `select substr(turn_key, 6) as k, workflow_id as a, '' as b, '' as c from trace_turns
      where project_id = '${P}' and workflow_id is not null`,
    ch: `SELECT trace_id AS k, arrayStringConcat(tasks, ',') AS a, '' AS b, '' AS c
      FROM trace_tasks FINAL WHERE project_id = '${P}'`,
  },
};

type Compared = { k: string; a: string; b: string; c: string };

async function assertSame(db: Db, table: string, count: number): Promise<void> {
  const query = COMPARED[table];
  assert.ok(query);
  const pg = sortRows(await selectRows<Compared>(db, sql.raw(query.pg)));
  const inCh = sortRows((await chRows(query.ch)) as Compared[]);
  assert.equal(pg.length, count, `${table}: rows in Postgres`);
  assert.deepEqual(inCh, pg, `${table}: ClickHouse holds the rows of Postgres`);
}

function sortRows(rows: Compared[]): Compared[] {
  return rows
    .map((row) => ({
      k: String(row.k),
      a: String(row.a),
      // ClickHouse writes a Decimal without its trailing zeros.
      b: String(row.b)
        .replace(/(\.\d*?)0+$/, "$1")
        .replace(/\.$/, ""),
      c: String(row.c),
    }))
    .sort((x, y) => x.k.localeCompare(y.k));
}

async function chRows(query: string): Promise<Record<string, unknown>[]> {
  const result = await ch.client.query({ query, format: "JSONEachRow" });
  return result.json();
}

async function setup(): Promise<Db> {
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${P}', '${ORG}', 'Agent', 'agent');
  `);
  for (const table of Object.keys(COMPARED)) {
    await ch.client.command({ query: `TRUNCATE TABLE ${table}` });
  }
  return drizzle(client, { schema }) as unknown as Db;
}

function modelCall(hash: string, traceId: string, historyTokens: number) {
  const at = new Date(Date.UTC(2026, 11, 1, 10));
  return {
    event: {
      projectId: P,
      occurredAt: at,
      provider: "openai",
      model: "gpt-4o",
      inputTokens: 300,
      outputTokens: 20,
      costUsd: "0.012000",
      dedupeHash: hash,
      traceId,
      spanId: `${traceId}-s`,
    },
    metric: {
      eventTime: at,
      tokensByCategory: {
        skills: 0,
        tools: 50,
        history: historyTokens,
        memory: 0,
        user_input: 10,
        unattributed: 0,
      },
      splits: {
        history_cached: 0,
        history_uncached: historyTokens,
        tools_used: 1,
        tools_unused: 0,
      },
      toolsTotalCount: 3,
      toolsUsedCount: 1,
      inputTokens: 300,
      outputTokens: 20,
      costUsd: "0.012000",
      categorizerVersion: 1,
    },
  };
}

function invoke(
  type: "invoke_end" | "invoke_error",
  eventId: string,
  tool: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    v: 2,
    ts: 1_790_000_000_000,
    session_id: "s",
    source_id: "w",
    event_id: eventId,
    type,
    tool_id: tool,
    ...extra,
  };
}

async function ingest(
  db: Db,
  source: "runtime" | "otlp",
  events: Record<string, unknown>[],
): Promise<void> {
  const { valid, rejected } = parseTraceEvents(events);
  assert.deepEqual(rejected, []);
  const parsed = valid.map((event) => ({
    ...event,
    ingestSource: source,
    // An OTel-derived row has its own idempotency key; the event id links it to the SDK's.
    ...(source === "otlp" ? { clientEventId: `otlp:${event.clientEventId}` } : {}),
  }));
  await insertTraceEvents(P, parsed, db as never);
}
