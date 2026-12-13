import { and, eq, gte, lt, sql } from "drizzle-orm";
import { sourceConditions } from "@/lib/ledger/closed-turns";
import { traceTurns } from "@/lib/ledger/schema";
import type { TurnSourceFilter } from "@/lib/ledger/types";
import type { BoundReadDb } from "@/lib/platform/db/statement-timeout";
import {
  countsTraces,
  type ReadingCoverage,
  readingCoverage,
  SMALL_PART_FACTOR,
} from "@/lib/readings/trace-signals/coverage";
import type { TurnSourceMix } from "@/lib/readings/trace-signals/view";
import { otelTraceSummaries } from "@/lib/synthesis/traces/schema";

/**
 * Counts what a reading's window holds now, for its coverage. Two range counts on
 * one row per run (`trace_turns_closed_ended_idx`, then the trace rollup's
 * `(project_id, started_at)`), never the spans, and each stops at a limit.
 */

/** Rows one count reads at most, unless twice the runs read is more. */
export const COVERAGE_COUNT_CAP = 100_000;

const DAY_MS = 86_400_000;

export type CoverageDb = Pick<BoundReadDb, "select">;

export interface CoverageRun {
  readAt: Date | null;
  windowDays: number;
  turnsScanned: number;
  turnsInWindow?: number | undefined;
  mix: TurnSourceMix;
}

export async function loadReadingCoverage(
  projectId: string,
  run: CoverageRun,
  until: Date,
  db: CoverageDb,
  /** One source of the project (FCI-99): its turns only, and no trace count (traces have no source). */
  source?: TurnSourceFilter,
): Promise<ReadingCoverage> {
  const since = new Date(until.getTime() - run.windowDays * DAY_MS);
  const read = Math.max(run.turnsScanned, run.turnsInWindow ?? 0);
  const cap = Math.max(COVERAGE_COUNT_CAP, read * SMALL_PART_FACTOR);
  const turns = db
    .select({ one: sql`1`.as("one") })
    .from(traceTurns)
    .where(
      and(
        eq(traceTurns.projectId, projectId),
        eq(traceTurns.status, "closed"),
        gte(traceTurns.endedAt, since),
        lt(traceTurns.endedAt, until),
        ...sourceConditions(source),
      ),
    )
    .limit(cap)
    .as("held");
  const traces = db
    .select({ one: sql`1`.as("one") })
    .from(otelTraceSummaries)
    .where(
      and(
        eq(otelTraceSummaries.projectId, projectId),
        gte(otelTraceSummaries.startedAt, since),
        lt(otelTraceSummaries.startedAt, until),
        // An agent's trace: a web request or a queue job sent beside it is no run.
        sql`(${otelTraceSummaries.llmCalls} > 0 or ${otelTraceSummaries.toolCalls} > 0
          or cardinality(${otelTraceSummaries.agents}) > 0 or cardinality(${otelTraceSummaries.models}) > 0
          or cardinality(${otelTraceSummaries.tools}) > 0)`,
      ),
    )
    .limit(cap)
    .as("held");
  const n = { n: sql<number>`count(*)::int` };
  const [held] = await db.select(n).from(turns);
  const [traced] = countsTraces(run.mix) && !source ? await db.select(n).from(traces) : [];
  return readingCoverage({
    ...run,
    held: { turns: held?.n ?? 0, traces: traced?.n ?? 0, cap },
  });
}
