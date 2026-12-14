/**
 * Preload of the web test runs: `--import ./scripts/test-clickhouse.mts`. ClickHouse is the store
 * of the trace data and is required (ADR-0025), so each test process gets a migrated throwaway
 * database on the server of `TEST_CLICKHOUSE_URL`, and the deployment's settings point at it with
 * `telemetry.clickhouse.only` on: what the app writes, the readers read back from ClickHouse.
 * Without `TEST_CLICKHOUSE_URL` it does nothing (`lib/platform/clickhouse/test-support.ts`).
 */
import { isMainThread } from "node:worker_threads";

// Only a test process: not the runner, and not a thread or a process that a test starts.
const isTestProcess = isMainThread && process.env.NODE_TEST_CONTEXT === "child-v8";

if (isTestProcess && process.env.TEST_CLICKHOUSE_URL?.trim()) {
  const { useTestClickHouseForProcess } = await import("@/lib/platform/clickhouse/test-support");
  await useTestClickHouseForProcess();
}
