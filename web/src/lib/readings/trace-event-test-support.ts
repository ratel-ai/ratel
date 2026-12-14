import { seedTraceEvents } from "@/lib/platform/clickhouse/seed/test-support";
import { testProcessClickHouse } from "@/lib/platform/clickhouse/test-support";

/**
 * Trace events for the readings' tests, in ClickHouse (ADR-0025). The test process has its own
 * ClickHouse database (`scripts/test-clickhouse.mts`) that every test of the file shares, while
 * each test opens its own Postgres: {@link clearTraceEvents} gives a test an empty one.
 */

/** One event as `seedTraceEvents` takes it, the `trace_events` insert shape. */
export type SeedEvent = Parameters<typeof seedTraceEvents>[0][number];

/** Writes these events (and their hits) to ClickHouse. */
export async function seedEvents(events: readonly SeedEvent[]): Promise<void> {
  await seedTraceEvents(events);
}

/** Empties the process database's trace events, their hits and the tool calls made from them. */
export async function clearTraceEvents(): Promise<void> {
  const clickHouse = testProcessClickHouse();
  if (!clickHouse) throw new Error("no test ClickHouse: run with the test preload");
  for (const table of ["trace_events", "trace_event_hits", "tool_calls"])
    await clickHouse.client.command({ query: `TRUNCATE TABLE ${table}` });
}

/** The live events of a project, as `trace_events FINAL` holds them. */
export async function storedEvents<T = Record<string, unknown>>(
  projectId: string,
  columns = "*",
  where = "1",
  orderBy = "id",
): Promise<T[]> {
  const clickHouse = testProcessClickHouse();
  if (!clickHouse) throw new Error("no test ClickHouse: run with the test preload");
  const result = await clickHouse.client.query({
    query: `SELECT ${columns} FROM trace_events FINAL WHERE project_id = {projectId:String} AND (${where}) ORDER BY ${orderBy}`,
    query_params: { projectId },
    format: "JSONEachRow",
  });
  return (await result.json()) as T[];
}

/**
 * Changes stored events in place, as a test's `update trace_events` did in Postgres: a
 * ClickHouse mutation, waited for. `set` is ClickHouse SQL; `event_time` is not derived again, so
 * a test that moves `occurred_at` or `received_at` sets it too.
 */
export async function updateTraceEvents(set: string, where = "1"): Promise<void> {
  const clickHouse = testProcessClickHouse();
  if (!clickHouse) throw new Error("no test ClickHouse: run with the test preload");
  await clickHouse.client.command({
    query: `ALTER TABLE trace_events UPDATE ${set} WHERE ${where}`,
    clickhouse_settings: { mutations_sync: "2" },
  });
}

/**
 * The Postgres foreign keys from the readings' own tables to `trace_events`
 * (`intent_cluster_assignments`, `query_intent_occurrences`). The events are stored in
 * ClickHouse only, so the Postgres `trace_events` is empty and a reading's row could not name
 * its event. The migration that drops them comes with the removal of the Postgres trace tables
 * (RTL-2282); until then a test drops them in its own database.
 */
export async function dropTraceEventForeignKeys(client: {
  exec(sql: string): Promise<unknown>;
}): Promise<void> {
  await client.exec(`
    ALTER TABLE intent_cluster_assignments
      DROP CONSTRAINT IF EXISTS intent_cluster_assignments_trace_event_id_trace_events_id_fk;
    ALTER TABLE query_intent_occurrences
      DROP CONSTRAINT IF EXISTS query_intent_occurrences_trace_event_id_trace_events_id_fk;
  `);
}
