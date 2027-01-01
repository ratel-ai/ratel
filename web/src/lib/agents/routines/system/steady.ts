import { and, eq, gt, sql } from "drizzle-orm";
import { steadyToolFailuresCh } from "@/lib/agents/clickhouse-reads";
import { agentEvents } from "@/lib/agents/schema";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { getDb } from "@/lib/platform/db/client";
import { projects } from "@/lib/platform/projects/schema";

/**
 * The steady failures of the trace sweep: a tool that fails at the same rate each day. The rules of
 * `sweep.ts` compare a day with the day before, so they never see one. An investigation costs a run
 * of the strong model, so a tool gets one in 7 days at most. The outbox (`agent_events`) remembers
 * it: one event for each start, of a source that no trigger names. A run that failed or stopped found
 * nothing, so a later sweep tries again, up to {@link MAX_STARTS} starts in the 7 days. The sample project has a
 * failing tool by design, so it gets none.
 */

const DAY_MS = 24 * 60 * 60_000;
export const STEADY_WINDOW_MS = 7 * DAY_MS;
/** What counts as steady: this share of the calls, this many failed calls, on this many days. */
const STEADY = { minShare: 0.1, minErrors: 10, minDays: 4, samples: 5, limit: 20 };

/** The starts of a tool in the window: a run that never ends well must not cost more than this. */
const MAX_STARTS = 3;
/** How long a start that did not end keeps its tool: longer than a run. */
const HOLD_MS = 60 * 60_000;

const SOURCE = "trace_sweep";
const TYPE = "trace_sweep.steady_failure";

export type SteadyFailure = {
  tool: string;
  /** The calls of the last 7 days, and how many failed. */
  calls: number;
  errors: number;
  sampleTraceIds: string[];
};

type Start = { tool: string; done?: boolean };

/**
 * The steady failure that this sweep investigates, or null: the tool with the most failed calls that
 * no sweep investigated in the last 7 days. It is taken at once, with the project row locked, so two
 * sweeps at the same time never take the same tool. `done` ends its turn, once the run ended well.
 */
export async function takeSteadyFailure(
  db: ReturnType<typeof getDb>,
  { projectId, organizationId }: { projectId: string; organizationId: string },
  now: Date,
): Promise<(SteadyFailure & { done(): Promise<void> }) | null> {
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
      .select({ payload: agentEvents.payload, at: agentEvents.occurredAt })
      .from(agentEvents)
      .where(
        and(
          eq(agentEvents.projectId, projectId),
          eq(agentEvents.type, TYPE),
          gt(agentEvents.occurredAt, from),
        ),
      );
    const starts = taken.map(({ payload, at }) => ({ ...(payload as Start), at }));
    const next = failures.find(({ tool }) => {
      const own = starts.filter((start) => start.tool === tool);
      const held = own.some(({ done, at }) => done || now.getTime() - at.getTime() < HOLD_MS);
      return !held && own.length < MAX_STARTS;
    });
    if (!next) return null;
    const dedupeKey = `${TYPE}:${next.tool}:${now.toISOString()}`;
    await tx.insert(agentEvents).values({
      projectId,
      organizationId,
      source: SOURCE,
      type: TYPE,
      occurredAt: now,
      subjects: [{ kind: "tool", id: next.tool }],
      payload: { tool: next.tool, calls: next.calls, errors: next.errors },
      severity: "low",
      dedupeKey,
    });
    const done = async () => {
      await db
        .update(agentEvents)
        .set({ payload: sql`${agentEvents.payload} || '{"done": true}'::jsonb` })
        .where(and(eq(agentEvents.projectId, projectId), eq(agentEvents.dedupeKey, dedupeKey)));
    };
    return { ...next, done };
  });
}
