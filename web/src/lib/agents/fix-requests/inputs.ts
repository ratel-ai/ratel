import { and, desc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";
import { badgeOf } from "@/lib/views/eval-gate/service";
import { isTimedOut, listSetsWithLatestRun } from "@/lib/views/eval-gate/store";
import { fixDrafts } from "@/lib/views/fix-drafts/schema";
import { listProjectShipments } from "@/lib/views/fixes/loop-queries";
import type { Fix } from "@/lib/views/fixes/types";
import { type PromptFixFacts, promptFixFacts } from "@/lib/views/prompt-edits/fixes";
import { taskEvalRuns } from "@/lib/views/task-evals/schema";
import { SCORER_VERSION } from "@/lib/views/task-scorers/engine";
import { fixKey } from "./key";
import { type FixRequestRow, fixRequests } from "./schema";
import { type DraftStatus, type EvalResult, fixStage, type StageResult } from "./stage";

/**
 * What the stage of each fix of a project is read from (RTL-2302): one read of each fix table for
 * the whole project, so a list of fixes costs the same reads as one fix. `stageOf` turns the facts
 * of one fix into its stage, its content key and its requests.
 */

export type FixFacts = {
  /** Each fix's latest evals: its own eval set's run and each task's latest simulation. */
  evals: Map<string, EvalResult[]>;
  drafts: Map<string, { id: string; status: DraftStatus }>;
  shippedFixIds: Set<string>;
  /** Fixes with a measure after their shipment that waits or runs. */
  measuringFixIds: Set<string>;
  /** Each fix's requests, newest first. */
  requests: Map<string, FixRequestRow[]>;
  /** Each prompt-edit fix's versions and state (RTL-2303), by fix id. */
  prompts: Map<string, PromptFixFacts>;
};

export type FixState = StageResult & {
  fixId: string;
  /** The content key of the fix now (`key.ts`). */
  key: string;
  /** The open requests of the fix (one per decision at most). */
  open: FixRequestRow[];
  /** Every request of the fix, newest first: its decision history. */
  history: FixRequestRow[];
};

type Db = ReturnType<typeof getDb>;

const DRAFT_STATUSES: readonly DraftStatus[] = ["drafting", "ready", "budget_refused", "failed"];

/** The facts of every fix of the project. */
export async function loadFixFacts(projectId: string, db: Db = getDb()): Promise<FixFacts> {
  const now = Date.now();
  const [sets, tasks, drafts, shipments, requests, prompts] = await Promise.all([
    listSetsWithLatestRun(projectId, db),
    db
      .selectDistinctOn([taskEvalRuns.fixId, taskEvalRuns.taskId])
      .from(taskEvalRuns)
      .where(and(eq(taskEvalRuns.projectId, projectId), eq(taskEvalRuns.kind, "simulation")))
      .orderBy(taskEvalRuns.fixId, taskEvalRuns.taskId, desc(taskEvalRuns.createdAt)),
    db
      .selectDistinctOn([fixDrafts.fixId], {
        id: fixDrafts.id,
        fixId: fixDrafts.fixId,
        status: fixDrafts.status,
      })
      .from(fixDrafts)
      .where(eq(fixDrafts.projectId, projectId))
      .orderBy(fixDrafts.fixId, desc(fixDrafts.createdAt)),
    listProjectShipments(projectId, db),
    db
      .select()
      .from(fixRequests)
      .where(eq(fixRequests.projectId, projectId))
      .orderBy(desc(fixRequests.createdAt)),
    promptFixFacts(projectId, new Date(now), db),
  ]);
  const measuring = await db
    .selectDistinct({ fixId: taskEvalRuns.fixId })
    .from(taskEvalRuns)
    .where(
      and(
        eq(taskEvalRuns.projectId, projectId),
        eq(taskEvalRuns.kind, "post_ship"),
        inArray(taskEvalRuns.status, ["queued", "running"]),
      ),
    );

  const evals = new Map<string, EvalResult[]>();
  const add = (fixId: string, result: EvalResult) =>
    evals.set(fixId, [...(evals.get(fixId) ?? []), result]);
  for (const { set, run } of sets) {
    if (!run) continue;
    const badge = badgeOf(set, run, now);
    add(set.fixId, {
      id: run.id,
      status:
        badge.state === "pending"
          ? (run.status as "queued" | "running")
          : badge.state === "failed"
            ? "failed"
            : "completed",
      verdict: badge.state === "done" ? badge.verdict : null,
      stale: badge.state === "done" && badge.stale,
    });
  }
  for (const run of tasks) {
    const live = run.status === "queued" || run.status === "running";
    add(run.fixId, {
      id: run.id,
      status: live && isTimedOut(run, now) ? "failed" : run.status,
      verdict: run.status === "completed" ? run.verdict : null,
      // A simulation scored by an older scorer no longer says what the task scores now.
      stale: run.scorerVersion !== SCORER_VERSION,
    });
  }

  const byFix = new Map<string, FixRequestRow[]>();
  for (const row of requests) byFix.set(row.fixId, [...(byFix.get(row.fixId) ?? []), row]);

  return {
    evals,
    drafts: new Map(
      drafts
        .filter((row) => (DRAFT_STATUSES as readonly string[]).includes(row.status))
        .map((row) => [row.fixId, { id: row.id, status: row.status as DraftStatus }]),
    ),
    shippedFixIds: new Set(shipments.map((row) => row.fixId)),
    measuringFixIds: new Set(measuring.map((row) => row.fixId)),
    requests: byFix,
    prompts,
  };
}

/** One fix's stage, key and requests; `archived` when the fix left the open list. */
export function stateOf(
  fix: Pick<Fix, "id" | "aliases">,
  facts: FixFacts,
  options: { archived?: boolean } = {},
): FixState {
  const ids = [fix.id, ...fix.aliases];
  const evals = facts.evals.get(fix.id) ?? [];
  const draft = facts.drafts.get(fix.id) ?? null;
  const prompt = facts.prompts.get(fix.id);
  const key = fixKey({
    fixId: fix.id,
    evalIds: evals.map((run) => run.id),
    draftId: draft?.id ?? null,
    versionKey: prompt?.versionKey ?? null,
  });
  const history = facts.requests.get(fix.id) ?? [];
  // Approved, or handed to the person's coding agent: either way the fix is applying.
  const approved = history.some(
    (row) =>
      row.status === "resolved" &&
      ((row.decision === "approve" && row.outcome === "approved") ||
        (row.decision === "handoff" && row.outcome === "handed_off")) &&
      row.fixKey === key,
  );
  const result = fixStage({
    archived: options.archived ?? false,
    draft,
    evals,
    approved,
    shipped: ids.some((id) => facts.shippedFixIds.has(id)),
    measuring: ids.some((id) => facts.measuringFixIds.has(id)),
    ...(prompt
      ? {
          prompt: {
            baseMoved: prompt.baseMoved,
            pullRequestOpen: prompt.pullRequestOpen,
            blockedReason: prompt.blockedReason,
            budgetRefused: prompt.budgetRefused,
          },
        }
      : {}),
  });
  return {
    ...result,
    fixId: fix.id,
    key,
    open: history.filter((row) => row.status === "open"),
    history,
  };
}
