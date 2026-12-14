import type { ClickHouseClient } from "@clickhouse/client";
import { and, count, eq, gt, gte, sql } from "drizzle-orm";
import { ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import { otelTraceSummaries } from "@/lib/synthesis/traces/schema";
import { BASE_WINDOW_MS, type ProjectBase } from "./project-base";

/**
 * The project's last week, from the trace summaries: ClickHouse's `traces` when the trace reads use
 * it (with `telemetry.clickhouse.only`, `otel_trace_summaries` holds no row), else Postgres.
 */
export async function readProjectBase(
  projectId: string,
  now: Date = new Date(),
  db: Pick<ReturnType<typeof getDb>, "select"> = getDb(),
): Promise<ProjectBase> {
  const client = await telemetryReadClient();
  if (client) return readProjectBaseCh(client, projectId, now);
  const day = sql`date_trunc('day', ${otelTraceSummaries.startedAt} at time zone 'UTC')`;
  const costed = gt(otelTraceSummaries.costUsd, "0");
  const [row] = await db
    .select({
      traces: count(),
      days: sql<number>`count(distinct ${day})`.mapWith(Number),
      costedTraces: sql<number>`count(*) filter (where ${costed})`.mapWith(Number),
      costedDays: sql<number>`count(distinct ${day}) filter (where ${costed})`.mapWith(Number),
    })
    .from(otelTraceSummaries)
    .where(
      and(
        eq(otelTraceSummaries.projectId, projectId),
        gte(otelTraceSummaries.startedAt, new Date(now.getTime() - BASE_WINDOW_MS)),
      ),
    );
  return {
    traces: { traces: row?.traces ?? 0, days: row?.days ?? 0 },
    costed: { traces: row?.costedTraces ?? 0, days: row?.costedDays ?? 0 },
  };
}

async function readProjectBaseCh(
  client: ClickHouseClient,
  projectId: string,
  now: Date,
): Promise<ProjectBase> {
  const [row] = await chRows<{
    traces: string;
    days: string;
    costed_traces: string;
    costed_days: string;
  }>(
    client,
    ch`SELECT count() AS traces, uniqExact(toDate(started_at)) AS days,
        countIf(cost_usd > 0) AS costed_traces,
        uniqExactIf(toDate(started_at), cost_usd > 0) AS costed_days
      FROM traces FINAL
      WHERE project_id = ${projectId}
        AND started_at >= ${new Date(now.getTime() - BASE_WINDOW_MS)}`,
  );
  return {
    traces: { traces: Number(row?.traces ?? 0), days: Number(row?.days ?? 0) },
    costed: { traces: Number(row?.costed_traces ?? 0), days: Number(row?.costed_days ?? 0) },
  };
}
