import { and, count, eq, gt, gte, sql } from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";
import { otelTraceSummaries } from "@/lib/synthesis/traces/schema";
import { BASE_WINDOW_MS, type ProjectBase } from "./project-base";

/** The project's last week, from the trace summaries. */
export async function readProjectBase(
  projectId: string,
  now: Date = new Date(),
  db: Pick<ReturnType<typeof getDb>, "select"> = getDb(),
): Promise<ProjectBase> {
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
