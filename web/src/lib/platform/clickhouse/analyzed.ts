import type { ClickHouseClient } from "@clickhouse/client";
import { sql } from "drizzle-orm";
import { analyzedTraceCondition } from "@/lib/platform/analysis-filter";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";

/**
 * The ClickHouse client of an analysis read (ADR-0025, stage 5), or null to read Postgres. The
 * analysis filter of an edition (`analysis-filter.ts`) is Postgres SQL over its own tables: when
 * the edition filters the project's traces, the read stays in Postgres, where the filter applies.
 */
export async function analysisReadClient(projectId: string): Promise<ClickHouseClient | null> {
  const client = await telemetryReadClient();
  if (!client) return null;
  const filtered = await analyzedTraceCondition(projectId, sql`trace_id`);
  return filtered ? null : client;
}
