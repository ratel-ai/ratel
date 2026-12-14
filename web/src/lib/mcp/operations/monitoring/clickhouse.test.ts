import assert from "node:assert/strict";
import { test } from "node:test";
import { resetConfigForTests } from "@/config";
import { assembleOperations } from "@/lib/mcp/operations";

const IDS = [
  "backfill_project_telemetry",
  "copy_back_project_telemetry",
  "get_clickhouse_sync_status",
];

function idsWith(url: string | undefined): string[] {
  const saved = process.env.CLICKHOUSE_URL;
  const savedOnly = process.env.CLICKHOUSE_ONLY;
  if (url === undefined) delete process.env.CLICKHOUSE_URL;
  else process.env.CLICKHOUSE_URL = url;
  // The test preload sets CLICKHOUSE_ONLY, which needs a URL.
  delete process.env.CLICKHOUSE_ONLY;
  resetConfigForTests();
  try {
    return assembleOperations()
      .map((operation) => operation.id)
      .filter((id) => IDS.includes(id))
      .sort();
  } finally {
    if (saved === undefined) delete process.env.CLICKHOUSE_URL;
    else process.env.CLICKHOUSE_URL = saved;
    if (savedOnly !== undefined) process.env.CLICKHOUSE_ONLY = savedOnly;
    resetConfigForTests();
  }
}

test("the ClickHouse copy tools exist only with a ClickHouse URL", () => {
  assert.deepEqual(idsWith(undefined), []);
  assert.deepEqual(idsWith("http://localhost:8123"), IDS);
});

test("the sync status reads, the backfill writes", () => {
  const operations = new Map(
    assembleOperations({ clickhouse: true }).map((operation) => [operation.id, operation]),
  );
  assert.equal(operations.get("get_clickhouse_sync_status")?.mutates, false);
  assert.equal(operations.get("backfill_project_telemetry")?.mutates, true);
  assert.equal(
    assembleOperations({ clickhouse: true, includeWrites: false }).some(
      (operation) => operation.id === "backfill_project_telemetry",
    ),
    false,
  );
});
