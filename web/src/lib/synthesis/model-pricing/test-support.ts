import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import { seedSpans } from "@/lib/platform/clickhouse/seed/test-support";
import { testProcessClickHouse } from "@/lib/platform/clickhouse/test-support";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { refreshTraceSummaries } from "@/lib/synthesis/traces/summary-refresh";

/** The projects, calls and summaries of the re-price tests. */

export const ORG = "22222222-2222-4222-8222-222222222221";
export const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
// Owned (ADR-0004): organizations are the edition's, so a change names its organization by id.
export const PROJECT = "11111111-1111-4111-8111-111111111111";
export const OTHER = "11111111-1111-4111-8111-111111111112";
export const ELSEWHERE = "11111111-1111-4111-8111-111111111113";

export type Db = ReturnType<typeof getDb>;

export const clickHouse = () => {
  const test = testProcessClickHouse();
  if (!test) throw new Error("ClickHouse is required: set TEST_CLICKHOUSE_URL");
  return test.client;
};

export async function setup(open = createMigratedPGlite): Promise<{ client: PGlite; db: Db }> {
  // The runs without a project read every project's spans: each test starts with none.
  for (const table of ["spans", "traces", "model_calls"])
    await clickHouse().command({ query: `TRUNCATE TABLE ${table}` });
  const client = await open();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Org', 'org'), ('${OTHER_ORG}', 'Other', 'other');
    insert into projects (id, organization_id, name, slug) values
      ('${PROJECT}', '${ORG}', 'A', 'a'), ('${OTHER}', '${ORG}', 'B', 'b'), ('${ELSEWHERE}', '${OTHER_ORG}', 'C', 'c');
  `);
  return { client, db: drizzle(client, { schema }) as unknown as Db };
}

let spanSeq = 0;
export async function span(
  _client: PGlite,
  projectId: string,
  model: string | null,
  usage: { input: number | null; output: number | null; cached?: number; written?: number },
  costUsd: string | null = null,
  extraAttributes: Record<string, unknown> = {},
  startedAt = new Date(),
): Promise<string> {
  spanSeq += 1;
  const id = `b0000000-0000-4000-8000-${String(spanSeq).padStart(12, "0")}`;
  const attributes = {
    ...(usage.written ? { "gen_ai.usage.cache_creation.input_tokens": usage.written } : {}),
    ...extraAttributes,
  };
  const now = new Date();
  await seedSpans([
    {
      id,
      projectId,
      traceId: "trace",
      spanId: `span${spanSeq}`,
      name: "chat",
      kind: 1,
      spanClass: "llm_call",
      startedAt,
      endedAt: startedAt,
      durationMs: 1,
      statusCode: 0,
      model,
      inputTokens: usage.input,
      outputTokens: usage.output,
      cachedTokens: usage.cached ?? null,
      costUsd,
      attributes,
      // Received before the summary sweep's least lag, so a sweep sees it.
      receivedAt: new Date(now.getTime() - 120_000),
    },
  ]);
  return id;
}

export async function event(
  client: PGlite,
  projectId: string,
  model: string,
  input: number,
  output: number,
  spanId: string | null = null,
  costUsd: string | null = null,
  occurredAt: Date | null = new Date(),
): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `insert into events (project_id, occurred_at, model, input_tokens, output_tokens, cost_usd, trace_id, span_id)
     values ($1, $8, $2, $3, $4, $7, $5, $6) returning id`,
    [projectId, model, input, output, spanId ? "trace" : null, spanId, costUsd, occurredAt],
  );
  const id = rows[0]!.id;
  await client.query(
    `insert into event_metrics (event_id, project_id, event_time, tokens_by_category, splits, input_tokens, output_tokens, cost_usd, categorizer_version)
     values ($1, $2, now(), '{}', '{}', $3, $4, $5, 1)`,
    [id, projectId, input, output, costUsd],
  );
  return id;
}

/** The cost of a span in ClickHouse, as Postgres printed `numeric(12,6)`. */
export async function spanCost(_client: PGlite, id: string): Promise<string | null> {
  const [row] = await chRows<{ cost: string | null }>(
    clickHouse(),
    ch`SELECT toString(cost_usd) AS cost FROM spans FINAL WHERE id = ${id}`,
  );
  return fixed(row!.cost);
}

export const fixed = (value: string | null): string | null =>
  value === null ? null : Number(value).toFixed(6);

export async function eventCosts(
  client: PGlite,
  id: string,
): Promise<[string | null, string | null]> {
  const { rows } = await client.query<{ event: string | null; metric: string | null }>(
    `select e.cost_usd::text as event, m.cost_usd::text as metric from events e join event_metrics m on m.event_id = e.id where e.id = $1`,
    [id],
  );
  return [rows[0]!.event, rows[0]!.metric];
}

export const DAY_MS = 86_400_000;
let rowSeq = 0;
/** A model call (or a tool span, with no model) of `trace`; `gpt-4o` costs $2.50 per 1M input. */
export function call(
  traceId: string,
  startedAt: Date,
  over: Partial<Parameters<typeof seedSpans>[0][number]> = {},
): Parameters<typeof seedSpans>[0][number] {
  rowSeq += 1;
  return {
    id: `c0000000-0000-4000-8000-${String(rowSeq).padStart(12, "0")}`,
    projectId: PROJECT,
    traceId,
    spanId: `s${rowSeq}`,
    name: "chat",
    kind: 1,
    spanClass: "llm_call",
    startedAt,
    endedAt: startedAt,
    durationMs: 1,
    statusCode: 0,
    model: "gpt-4o",
    inputTokens: 1_000_000,
    outputTokens: 0,
    costUsd: null,
    attributes: {},
    receivedAt: new Date(startedAt.getTime() + 1_000),
    ...over,
  };
}

export type Summary = { cost: number; input: number; updatedAt: string; startedAt: string };
export async function summaryOf(traceId: string): Promise<Summary> {
  const [row] = await chRows<Summary>(
    clickHouse(),
    ch`SELECT cost_usd AS cost, input_tokens AS input, toString(updated_at) AS updatedAt,
        toString(started_at) AS startedAt
      FROM traces FINAL WHERE project_id = ${PROJECT} AND trace_id = ${traceId}`,
  );
  assert.ok(row, traceId);
  return row;
}

/** Sweeps the summaries of every stored span, also of the spans received just now. */
export const sweep = (db: Db) => refreshTraceSummaries({ visibilityLagMs: 0 }, db);

/** Another process: outside the open ClickHouse writes of the run that is tested. */
const elsewhere = AsyncLocalStorage.snapshot();

/** `db`, with `during` run at each transaction: before it starts, or once it is committed. */
export function around(
  db: Db,
  when: "before" | "after",
  during: (transaction: number) => Promise<void>,
): Db {
  let transaction = 0;
  return new Proxy(db, {
    get(target, name) {
      if (name !== "transaction") return Reflect.get(target, name);
      return async (work: Parameters<Db["transaction"]>[0]) => {
        transaction += 1;
        if (when === "before") await elsewhere(during, transaction);
        const result = await target.transaction(work);
        if (when === "after") await elsewhere(during, transaction);
        return result;
      };
    },
  });
}
