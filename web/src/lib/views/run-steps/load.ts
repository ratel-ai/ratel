import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";
import { parseStoredRunSteps } from "@/lib/readings/trace-signals/run-steps/types";
import { traceSignalRuns } from "@/lib/readings/trace-signals/schema";
import { buildRunSteps, type RunStepsModel } from "@/lib/views/run-steps/model";

/**
 * Tasks › By steps' data (ADR-0020): the step sequences the latest completed signal run stored. A run
 * stored while the `runSteps` switch was off, or before step sequences existed, has none: the page then says it is not read.
 */

export type FlowsLoadDb = Pick<ReturnType<typeof getDb>, "select">;

export async function loadRunSteps(
  projectId: string,
  db: FlowsLoadDb = getDb(),
): Promise<RunStepsModel> {
  const [row] = await db
    .select({
      flows: sql<unknown>`${traceSignalRuns.summary} -> 'runSteps'`,
      at: traceSignalRuns.createdAt,
    })
    .from(traceSignalRuns)
    .where(
      and(
        eq(traceSignalRuns.projectId, projectId),
        eq(traceSignalRuns.status, "completed"),
        sql`${traceSignalRuns.summary} ? 'runSteps'`,
      ),
    )
    .orderBy(desc(traceSignalRuns.createdAt))
    .limit(1);
  const flows = parseStoredRunSteps(row?.flows);
  return buildRunSteps(projectId, flows, flows ? (row?.at ?? null) : null);
}
