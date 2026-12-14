import type { ClickHouseClient } from "@clickhouse/client";
import { type ChSql, ch, chRows, raw } from "@/lib/platform/clickhouse/read-sql";
import { testProcessClickHouse } from "@/lib/platform/clickhouse/test-support";

/**
 * Test reads of the trace data in ClickHouse, the store the app reads it from (ADR-0025). The
 * rows come back in the camel case shape of the old Postgres rows (`otelTraceSummaries`,
 * `otelSpans`): times as `Date`, counts as numbers, `costUsd` as a 6 decimal text.
 */

/** The client of this test process's ClickHouse database (`scripts/test-clickhouse.mts`). */
export function testClickHouseClient(): ClickHouseClient {
  const ch = testProcessClickHouse();
  if (!ch) throw new Error("TEST_CLICKHOUSE_URL is not set: ClickHouse is required");
  return ch.client;
}

/**
 * Empties the trace tables of this process's database: the summary sweep walks every project's
 * spans, so a test of it starts from none.
 */
export async function truncateTraceTables(
  tables: readonly string[] = ["spans", "traces", "model_calls", "tool_calls", "trace_events"],
): Promise<void> {
  const client = testClickHouseClient();
  for (const table of tables) await client.command({ query: `TRUNCATE TABLE ${table}` });
}

/**
 * Sets the receipt time of the stored spans (of one project, or all). The ClickHouse sweep reads
 * a span once it is a minute old (`CLICKHOUSE_VISIBILITY_LAG_MS`): a test that ingests spans now
 * and sweeps them at once moves their receipt back first. A later time than the last sweep's
 * makes the sweep read them again.
 */
export async function receiveSpansAt(at: Date, projectId?: string): Promise<void> {
  const time = at.toISOString().replace("T", " ").replace("Z", "");
  await testClickHouseClient().command({
    query: `ALTER TABLE spans UPDATE received_at = toDateTime64('${time}', 6, 'UTC')
      WHERE ${projectId ? `project_id = '${projectId.replace(/'/g, "")}'` : "1"}
      SETTINGS mutations_sync = 2`,
  });
}

/**
 * Changes stored rows in place (`ALTER TABLE … UPDATE`, synchronous): a test's stand-in for rows
 * stored before a column was filled. `assignments` and `where` are ClickHouse SQL.
 */
export async function updateClickHouse(
  table: "spans" | "traces",
  assignments: string,
  where = "1",
): Promise<void> {
  await testClickHouseClient().command({
    query: `ALTER TABLE ${table} UPDATE ${assignments} WHERE ${where} SETTINGS mutations_sync = 2`,
  });
}

const NUMBERS = new Set([
  "input_tokens",
  "output_tokens",
  "cached_tokens",
  "reasoning_tokens",
  "tool_calls",
  "llm_calls",
  "first_input_tokens",
  "kind",
  "status_code",
  "search_top_k",
  "search_hit_count",
  "session_key_rank",
]);
const TIMES = new Set([
  "started_at",
  "ended_at",
  "received_at",
  "updated_at",
  "spans_max_received_at",
]);

function camel(name: string): string {
  return name.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

function fromClickHouse(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(row)) {
    let next = value;
    if (value !== null && NUMBERS.has(name)) next = Number(value);
    else if (typeof value === "string" && TIMES.has(name))
      next = new Date(`${value.replace(" ", "T")}Z`);
    out[camel(name)] = next;
  }
  return out;
}

/** The live trace summaries (`traces`), by project and trace, optionally of one project. */
export async function readTraceSummaries(projectId?: string): Promise<Record<string, unknown>[]> {
  const rows = await chRows<Record<string, unknown>>(
    testClickHouseClient(),
    ch`SELECT * EXCEPT (version, is_deleted, cost_usd), toDecimalString(cost_usd, 6) AS cost_usd
      FROM traces FINAL
      WHERE is_deleted = 0 ${projectId ? ch`AND project_id = ${projectId}` : raw("")}
      ORDER BY project_id, trace_id`,
  );
  return rows.map(fromClickHouse);
}

/**
 * The live spans (`spans`), by project, trace and span, optionally of one project. `attributes`
 * is the parsed `attributes_json`; `properties` stays the map.
 */
export async function readSpans(
  projectId?: string,
  where?: ChSql,
): Promise<Record<string, unknown>[]> {
  const rows = await chRows<Record<string, unknown>>(
    testClickHouseClient(),
    ch`SELECT * EXCEPT (version, is_deleted, attributes, attributes_json, cost_usd),
        if(cost_usd IS NULL, NULL, toDecimalString(cost_usd, 6)) AS cost_usd,
        attributes_json
      FROM spans FINAL
      WHERE is_deleted = 0 ${projectId ? ch`AND project_id = ${projectId}` : raw("")}
        ${where ? ch`AND ${where}` : raw("")}
      ORDER BY project_id, trace_id, span_id`,
  );
  return rows.map(({ attributes_json, ...row }) => ({
    ...fromClickHouse(row),
    attributes: attributes_json ? JSON.parse(String(attributes_json)) : {},
  }));
}
