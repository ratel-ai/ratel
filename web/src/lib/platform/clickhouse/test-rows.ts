import { testProcessClickHouse } from "@/lib/platform/clickhouse/test-support";

/**
 * Test reads of the trace data in the test process's ClickHouse (`scripts/test-clickhouse.mts`):
 * what a test used to read back from the Postgres tables of the trace data. One database serves
 * every test of a file, so a test that wants an empty store calls {@link clearTraceTables} first.
 */

/** The ClickHouse tables of the trace data, the derived ones included. */
export const TRACE_TABLES = [
  "spans",
  "logs",
  "traces",
  "scores",
  "trace_events",
  "trace_event_hits",
  "tool_calls",
  "model_calls",
] as const;

function client() {
  const ch = testProcessClickHouse();
  if (!ch) throw new Error("no test ClickHouse: run the tests with TEST_CLICKHOUSE_URL");
  return ch.client;
}

/**
 * The rows of a ClickHouse query, as JSON. A 64-bit number comes back as text: cast a count with
 * `toInt32(count())`. A time is `YYYY-MM-DD HH:MM:SS.ffffff`, UTC.
 */
export async function chTestRows<T = Record<string, unknown>>(query: string): Promise<T[]> {
  const result = await client().query({ query, format: "JSONEachRow" });
  return result.json<T>();
}

/** Empties the trace tables of the test process's ClickHouse. */
export async function clearTraceTables(): Promise<void> {
  for (const table of TRACE_TABLES)
    await client().command({ query: `TRUNCATE TABLE IF EXISTS ${table}` });
}

/**
 * Removes one project's rows from the trace tables. A table with no other project's rows is
 * truncated: a delete only masks the rows, and each later read pays for the masked parts.
 */
export async function clearProjectTraceRows(projectId: string): Promise<void> {
  const query_params = { projectId };
  for (const table of TRACE_TABLES) {
    const result = await client().query({
      query: `SELECT DISTINCT project_id = {projectId:String} AS own FROM ${table}`,
      query_params,
      format: "JSONEachRow",
    });
    const kinds = await result.json<{ own: number }>();
    if (!kinds.some(({ own }) => own)) continue;
    if (kinds.length === 1) await client().command({ query: `TRUNCATE TABLE ${table}` });
    else
      await client().command({
        query: `DELETE FROM ${table} WHERE project_id = {projectId:String}`,
        query_params,
        clickhouse_settings: { lightweight_deletes_sync: "2" },
      });
  }
}

/** Runs a ClickHouse statement that returns no rows (an `INSERT … SELECT` that changes test rows). */
export async function chTestCommand(query: string): Promise<void> {
  await client().command({ query });
}

/**
 * Moves the receipt of every stored span two minutes back, so that the summary sweep, which reads
 * a span from ClickHouse once it is a minute old (`CLICKHOUSE_VISIBILITY_LAG_MS`), reads them now.
 */
export async function settleSpans(): Promise<void> {
  await chTestCommand(`INSERT INTO spans
    SELECT * REPLACE (received_at - INTERVAL 2 MINUTE AS received_at, version + 1 AS version)
    FROM spans FINAL`);
}

/** The ClickHouse tables of the test database with a row that holds the text anywhere. */
export async function chTablesWith(text: string): Promise<string[]> {
  const tables = await chTestRows<{ name: string }>(
    `SELECT name FROM system.tables
      WHERE database = currentDatabase() AND engine LIKE '%MergeTree' ORDER BY name`,
  );
  const found: string[] = [];
  for (const { name } of tables) {
    const result = await client().query({
      query: `SELECT toInt32(count()) AS n FROM ${name} WHERE position(formatRow('TSVRaw', *), {text:String}) > 0`,
      query_params: { text },
      format: "JSONEachRow",
    });
    const [{ n }] = await result.json<{ n: number }>();
    if (n > 0) found.push(name);
  }
  return found;
}
