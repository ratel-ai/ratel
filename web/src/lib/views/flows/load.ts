import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";
import { parseStoredFlows } from "@/lib/readings/trace-signals/flows/types";
import { traceSignalRuns } from "@/lib/readings/trace-signals/schema";
import { buildFlowsPage, type FlowsPageModel } from "@/lib/views/flows/model";

/**
 * The Flows page's data (RAT-1787): the flows the latest completed signal run stored. A run
 * stored with `flows` off, or before flows existed, has none: the page then says it is not read.
 */

export type FlowsLoadDb = Pick<ReturnType<typeof getDb>, "select">;

export async function loadFlowsPage(
  projectId: string,
  db: FlowsLoadDb = getDb(),
): Promise<FlowsPageModel> {
  const [row] = await db
    .select({
      flows: sql<unknown>`${traceSignalRuns.summary} -> 'flows'`,
      at: traceSignalRuns.createdAt,
    })
    .from(traceSignalRuns)
    .where(
      and(
        eq(traceSignalRuns.projectId, projectId),
        eq(traceSignalRuns.status, "completed"),
        sql`${traceSignalRuns.summary} ? 'flows'`,
      ),
    )
    .orderBy(desc(traceSignalRuns.createdAt))
    .limit(1);
  const flows = parseStoredFlows(row?.flows);
  return buildFlowsPage(projectId, flows, flows ? (row?.at ?? null) : null);
}
