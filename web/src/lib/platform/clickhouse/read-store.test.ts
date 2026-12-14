import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { resetConfigForTests } from "@/config";
import { telemetryReadStore, withTelemetryReads } from "@/lib/platform/clickhouse/read-store";
import { setClickHouseReadinessForTest } from "@/lib/platform/clickhouse/readiness-state";

const saved = { url: process.env.CLICKHOUSE_URL, reads: process.env.CLICKHOUSE_READS };

function configure(url: string | undefined, reads?: string): void {
  if (url === undefined) delete process.env.CLICKHOUSE_URL;
  else process.env.CLICKHOUSE_URL = url;
  if (reads === undefined) delete process.env.CLICKHOUSE_READS;
  else process.env.CLICKHOUSE_READS = reads;
  resetConfigForTests();
}

afterEach(() => {
  configure(saved.url, saved.reads);
  setClickHouseReadinessForTest(false);
});

test("without a ClickHouse URL the reads stay on Postgres, even when a test picks ClickHouse", () => {
  configure(undefined);
  setClickHouseReadinessForTest(true);
  assert.equal(telemetryReadStore(), "postgres");
  assert.equal(
    withTelemetryReads("clickhouse", () => telemetryReadStore()),
    "postgres",
  );
});

test("with a URL the reads stay on Postgres until the telemetry migrations are complete", () => {
  configure("http://127.0.0.1:8123");
  setClickHouseReadinessForTest(false);
  assert.equal(telemetryReadStore(), "postgres");
  setClickHouseReadinessForTest(true);
  assert.equal(telemetryReadStore(), "clickhouse");
});

test("CLICKHOUSE_READS=postgres keeps the reads on Postgres on a migrated ClickHouse", () => {
  configure("http://127.0.0.1:8123", "postgres");
  setClickHouseReadinessForTest(true);
  assert.equal(telemetryReadStore(), "postgres");
});

test("withTelemetryReads picks the store for the reads inside it", () => {
  configure("http://127.0.0.1:8123");
  setClickHouseReadinessForTest(false);
  assert.equal(
    withTelemetryReads("clickhouse", () => telemetryReadStore()),
    "clickhouse",
  );
  setClickHouseReadinessForTest(true);
  assert.equal(
    withTelemetryReads("postgres", () => telemetryReadStore()),
    "postgres",
  );
});
