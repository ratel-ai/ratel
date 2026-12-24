import assert from "node:assert/strict";
import { test } from "node:test";
import { clickHouseSkip } from "@/lib/platform/clickhouse/test-support";

test("a ClickHouse test runs with a server, skips on a laptop without one, and never skips in CI", () => {
  assert.equal(clickHouseSkip("http://ratel:ratel@localhost:8123", undefined), false);
  assert.equal(clickHouseSkip(undefined, undefined), "TEST_CLICKHOUSE_URL is not set");
  assert.equal(clickHouseSkip(undefined, "false"), "TEST_CLICKHOUSE_URL is not set");
  assert.equal(clickHouseSkip(undefined, "true"), false);
});
