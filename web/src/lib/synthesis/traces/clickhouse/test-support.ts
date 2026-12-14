import type { ClickHouseClient } from "@clickhouse/client";
import { testProcessClickHouse } from "@/lib/platform/clickhouse/test-support";

/** The trace data tables of the ClickHouse database of a test process. */
const TRACE_TABLES = [
  "spans",
  "logs",
  "traces",
  "scores",
  "trace_events",
  "trace_event_hits",
  "tool_calls",
  "model_calls",
  "trace_tasks",
] as const;

/**
 * Empties the trace data of this test process's ClickHouse (the test preload gives each process its
 * own database). The trace tests make a new Postgres database per test with the same project ids,
 * so each one starts here with no trace data either.
 */
export async function clearTraceData(): Promise<void> {
  const client = traceClickHouse();
  await Promise.all(
    TRACE_TABLES.map((table) => client.command({ query: `TRUNCATE TABLE ${table}` })),
  );
}

/** The client of this test process's ClickHouse, to read back what a test wrote. */
export function traceClickHouse(): ClickHouseClient {
  const test = testProcessClickHouse();
  if (!test) throw new Error("no ClickHouse for this test process: set TEST_CLICKHOUSE_URL");
  return test.client;
}
