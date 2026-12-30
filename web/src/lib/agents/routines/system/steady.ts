import { and, eq, gt } from "drizzle-orm";
import { steadyToolFailuresCh } from "@/lib/agents/clickhouse-reads";
import { agentEvents } from "@/lib/agents/schema";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { getDb } from "@/lib/platform/db/client";
import { projects } from "@/lib/platform/projects/schema";

/**
 * The steady failures of the trace sweep: a tool that fails at the same rate each day. The rules of
 * `sweep.ts` compare a day with the day before, so they never see one. An investigation costs a run
 * of the strong model, so a tool gets one in 7 days at most. The outbox (`agent_events`) remembers
 * it: one event for each investigation, of a source that no trigger names. The sample project has a
 * failing tool by design, so it gets none.
 */

const DAY_MS = 24 * 60 * 60_000;
export const STEADY_WINDOW_MS = 7 * DAY_MS;
/** What counts as steady: this share of the calls, this many failed calls, on this many days. */
const STEADY = { minShare: 0.1, minErrors: 10, minDays: 4, samples: 5, limit: 20 };

const SOURCE = "trace_sweep";
const TYPE = "trace_sweep.steady_failure";

export type SteadyFailure = {
  tool: string;
  /** The calls of the last 7 days, and how many failed. */
  calls: number;
  errors: number;
  sampleTraceIds: string[];
};

/**
 * The steady failure that this sweep investigates, or null: the tool with the most failed calls that
 * no sweep took in the last 7 days. It is taken at once, with the project row locked, so two sweeps
 * at the same time never take the same tool.
 */
export async function takeSteadyFailure(
  db: ReturnType<typeof getDb>,
  { projectId, organizationId }: { projectId: string; organizationId: string },
  now: Date,
): Promise<SteadyFailure | null> {
  const from = new Date(now.getTime() - STEADY_WINDOW_MS);
  const failures = await steadyToolFailuresCh(
    await telemetryReadClient(),
    projectId,
    { from, recent: new Date(now.getTime() - DAY_MS), now },
    STEADY,
  );
  if (failures.length === 0) return null;
  return db.transaction(async (tx) => {
    const [project] = await tx
      .select({ isDemo: projects.isDemo })
      .from(projects)
      .where(eq(projects.id, projectId))
      .for("update");
    if (!project || project.isDemo) return null;
    const taken = await tx
      .select({ payload: agentEvents.payload })
      .from(agentEvents)
      .where(
        and(
          eq(agentEvents.projectId, projectId),
          eq(agentEvents.type, TYPE),
          gt(agentEvents.occurredAt, from),
        ),
      );
    const tools = new Set(taken.map(({ payload }) => (payload as { tool: string }).tool));
    const next = failures.find(({ tool }) => !tools.has(tool));
    if (!next) return null;
    await tx.insert(agentEvents).values({
      projectId,
      organizationId,
      source: SOURCE,
      type: TYPE,
      occurredAt: now,
      subjects: [{ kind: "tool", id: next.tool }],
      payload: { tool: next.tool, calls: next.calls, errors: next.errors },
      severity: "low",
      dedupeKey: `${TYPE}:${next.tool}:${now.toISOString()}`,
    });
    return next;
  });
}
