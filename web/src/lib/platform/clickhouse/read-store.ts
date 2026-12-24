import type { ClickHouseClient } from "@clickhouse/client";
import { clickHouse } from "@/lib/platform/clickhouse/client";

/**
 * The ClickHouse client of the trace reads. ClickHouse is the only store of the trace data and is
 * required (ADR-0025): a server does not start without `telemetry.clickhouse.url`, so a missing
 * one here is a script or a test without ClickHouse, and it throws.
 */
export async function telemetryReadClient(): Promise<ClickHouseClient> {
  const client = await clickHouse();
  if (!client)
    throw new Error(
      'ClickHouse is required: CLICKHOUSE_URL (or "telemetry.clickhouse.url") is not set, and the trace data is stored there',
    );
  return client;
}
