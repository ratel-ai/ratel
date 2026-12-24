import { ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { BASE_WINDOW_MS, type ProjectBase } from "./project-base";

/** The project's last week, from the trace summaries (ClickHouse's `traces`). */
export async function readProjectBase(
  projectId: string,
  now: Date = new Date(),
): Promise<ProjectBase> {
  const client = await telemetryReadClient();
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
