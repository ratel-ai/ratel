import { ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { BASE_WINDOW_MS, type BaseSample } from "./project-base";

/** The project's last week, from the trace summaries (ClickHouse's `traces`). */
export async function readProjectBase(
  projectId: string,
  now: Date = new Date(),
): Promise<BaseSample> {
  const client = await telemetryReadClient();
  const [row] = await chRows<{ traces: string; days: string }>(
    client,
    ch`SELECT count() AS traces, uniqExact(toDate(started_at)) AS days
      FROM traces FINAL
      WHERE project_id = ${projectId}
        AND started_at >= ${new Date(now.getTime() - BASE_WINDOW_MS)}`,
  );
  return { traces: Number(row?.traces ?? 0), days: Number(row?.days ?? 0) };
}
