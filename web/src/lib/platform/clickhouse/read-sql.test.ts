import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClickHouseClient } from "@clickhouse/client";
import { ch, chRows } from "@/lib/platform/clickhouse/read-sql";

/** A client that keeps the settings of each query and returns no rows. */
function recordingClient(): { client: ClickHouseClient; settings: Record<string, unknown>[] } {
  const settings: Record<string, unknown>[] = [];
  const client = {
    query: async (request: { clickhouse_settings: Record<string, unknown> }) => {
      settings.push(request.clickhouse_settings);
      return { json: async () => [] };
    },
  } as unknown as ClickHouseClient;
  return { client, settings };
}

test("a read sends its own settings beside the shared ones", async () => {
  const { client, settings } = recordingClient();
  await chRows(client, ch`SELECT 1`);
  await chRows(client, ch`SELECT 1`, { max_memory_usage: "1000" });
  const [shared, own] = settings;
  assert.equal(shared?.join_use_nulls, 1);
  assert.equal("max_memory_usage" in (shared ?? {}), false);
  assert.deepEqual(own, { ...shared, max_memory_usage: "1000" });
});
