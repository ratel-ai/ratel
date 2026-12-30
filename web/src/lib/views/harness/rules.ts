import { and, asc, eq } from "drizzle-orm";
import type { EvalScorer } from "@/lib/views/evals/domain/eval";
import { evalDefinitionOf } from "@/lib/views/evals/scorer-library";
import { TASK_SCORERS_ACTOR } from "@/lib/views/scorers/config";
import { traceScorers } from "@/lib/views/scorers/schema";
import { scorersOf } from "@/lib/views/scorers/store";
import type { Scorer } from "@/lib/views/scorers/types";
import type { HarnessDb } from "./queries";

/**
 * The approved eval rules of a project: its scorers that are on, that a person made or turned on, and
 * that answer pass or fail on a live task and on a test case. Not one of them: a scorer that the system
 * made and no person changed, a task preset, which no test case can have, and a scorer of some tasks
 * only, which says nothing about the other test cases.
 */
export type ApprovedRule = { scorer: Scorer; asEval: EvalScorer };

export async function approvedRules(projectId: string, db: HarnessDb): Promise<ApprovedRule[]> {
  const rows = await db
    .select()
    .from(traceScorers)
    .where(
      and(
        eq(traceScorers.projectId, projectId),
        eq(traceScorers.enabled, true),
        eq(traceScorers.scope, "all"),
      ),
    )
    .orderBy(asc(traceScorers.createdAt), asc(traceScorers.id));
  const byPerson = rows.filter(
    (row) => row.createdBy !== TASK_SCORERS_ACTOR || row.updatedBy !== TASK_SCORERS_ACTOR,
  );
  const scorers = await scorersOf(byPerson, db);
  return scorers.flatMap((scorer): ApprovedRule[] => {
    const found = evalDefinitionOf(scorer);
    if (!found.ok) return [];
    const { definition } = found;
    return [{ scorer, asEval: { id: scorer.id, name: scorer.name, gating: true, definition } }];
  });
}
