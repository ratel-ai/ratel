import type { ClickHouseClient } from "@clickhouse/client";
import { and, count, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { ch, chRows, raw } from "@/lib/platform/clickhouse/read-sql";
import { getLogger } from "@/lib/platform/logger";
import { sandboxRuns } from "@/lib/views/sandboxes/schema";
import { runCheck } from "@/lib/views/scorers/check";
import { targetConditionCh } from "@/lib/views/scorers/clickhouse-reads";
import { readsOf } from "@/lib/views/scorers/config";
import {
  JUDGE_BATCH_SIZE,
  type JudgeDeps,
  type JudgeEngine,
  judgeTraces,
  maxJudgeCallUsd,
} from "@/lib/views/scorers/judge";
import { insertTraceScores, scoredTraceIds } from "@/lib/views/scorers/store";
import { SWEEP_SETTLE_MS } from "@/lib/views/scorers/sweep";
import { loadScorerTraces } from "@/lib/views/scorers/traces";
import type { ScoreOutcome, ScorerTrace } from "@/lib/views/scorers/types";
import { monthBudget } from "./month-budget";
import type { HarnessDb } from "./queries";
import { type ApprovedRule, approvedRules } from "./rules";
import { harnessLiveSpend, harnessLiveTasks, harnessSettings } from "./schema";
import { settingsOf } from "./settings";
import { LIVE_TASKS_A_DAY, MIN_RULES } from "./thresholds";

/**
 * The steady measure of live quality (ADR-0039, decision 18): while a part is on, a fixed number of
 * live tasks a day, spread over the day, each with every approved eval rule. The scorers of the project
 * can take another share of the tasks, or all of them. A score is kept once for a scorer and a task, so
 * a task that the project scored already costs nothing here, and the other way round.
 */

const DAY_MS = 86_400_000;
/** The tasks that one tick chooses, and the ones that it scores: the other projects wait for it. */
export const TICK_TASKS = 20;
/** A task whose judge calls fail this often is given up. */
const MAX_ATTEMPTS = 5;
/** A claim older than this was left by a process that ended. */
const CLAIM_MS = 10 * 60_000;

const logger = getLogger("harness/live-scoring");

export type LiveScoringDeps = {
  db: HarnessDb;
  client: () => Promise<ClickHouseClient>;
  now: () => Date;
  /** The decision model of the project, as the scorers ask it. Null: none is configured. */
  engine: (projectId: string) => Promise<JudgeEngine | null>;
  judge?: Pick<JudgeDeps, "loadConversation" | "dailyBudgetUsd">;
};

export type LiveScoringResult = { chosen: number; scores: number };

/** The projects with a part that is on. */
export async function projectsWithPartOn(db: HarnessDb): Promise<string[]> {
  const rows = await db
    .select({ id: harnessSettings.projectId })
    .from(harnessSettings)
    .where(or(eq(harnessSettings.prompt, true), eq(harnessSettings.playbook, true)))
    .orderBy(sql`random()`);
  return rows.map(({ id }) => id);
}

export async function scoreLiveTasks(
  projectId: string,
  deps: LiveScoringDeps,
): Promise<LiveScoringResult> {
  const rules = await approvedRules(projectId, deps.db);
  if (rules.length < MIN_RULES) return { chosen: 0, scores: 0 };
  const engine = await deps.engine(projectId);
  // Without its judge a rule gives no score: the tasks wait, so each one gets all its scores.
  if (!engine && rules.some(({ scorer }) => scorer.kind === "judge")) {
    return { chosen: 0, scores: 0 };
  }
  const chosen = await chooseTasks(projectId, deps);
  return { chosen, scores: await scoreChosen(projectId, rules, engine, deps) };
}

/** The tasks that may be chosen until now: the share of the day that is over, since a part is on. */
export function quotaAt(now: Date, onSince: Date): number {
  const dayStart = Date.parse(now.toISOString().slice(0, 10));
  const from = Math.max(dayStart, onSince.getTime());
  return Math.min(
    LIVE_TASKS_A_DAY,
    Math.floor((LIVE_TASKS_A_DAY * Math.max(0, now.getTime() - from)) / DAY_MS),
  );
}

/** Chooses live tasks of the last day, up to what the time of the day allows. */
async function chooseTasks(projectId: string, deps: LiveScoringDeps): Promise<number> {
  const now = deps.now();
  const day = now.toISOString().slice(0, 10);
  /** How many more tasks the time of the day allows. */
  const roomIn = async (db: Pick<HarnessDb, "select">, onSince: Date) => {
    const [today] = await db
      .select({ tasks: count() })
      .from(harnessLiveTasks)
      .where(and(eq(harnessLiveTasks.projectId, projectId), eq(harnessLiveTasks.day, day)));
    return Math.min(TICK_TASKS, quotaAt(now, onSince) - (today?.tasks ?? 0));
  };
  const { onSince } = await settingsOf(projectId, deps.db);
  const room = onSince ? await roomIn(deps.db, onSince) : 0;
  if (room <= 0) return 0;
  const from = new Date(now.getTime() - DAY_MS);
  // A day more, because a run can start before midnight and its trace after it.
  const earlier = new Date(from.getTime() - DAY_MS).toISOString();
  const [known, tests] = await Promise.all([
    deps.db
      .select({ traceId: harnessLiveTasks.traceId })
      .from(harnessLiveTasks)
      .where(
        and(
          eq(harnessLiveTasks.projectId, projectId),
          sql`${harnessLiveTasks.chosenAt} >= ${earlier}::timestamptz`,
        ),
      ),
    // The runs of a sandbox are Ratel's own tests, not live traffic.
    deps.db
      .select({ traceId: sandboxRuns.traceId })
      .from(sandboxRuns)
      .where(
        and(
          eq(sandboxRuns.projectId, projectId),
          isNotNull(sandboxRuns.traceId),
          sql`${sandboxRuns.createdAt} >= ${earlier}::timestamptz`,
        ),
      ),
  ]);
  const skip = [...known, ...tests].flatMap(({ traceId }) => traceId ?? []);
  // The hash takes a steady sample: not only the newest tasks, and the same ones on each read.
  const rows = await chRows<{ trace_id: string }>(
    await deps.client(),
    ch`SELECT trace_id FROM traces FINAL
      WHERE project_id = ${projectId} AND started_at >= ${from}
        AND updated_at < ${new Date(now.getTime() - SWEEP_SETTLE_MS)}
        ${skip.length > 0 ? ch`AND trace_id NOT IN ${skip}` : raw("")}
      ORDER BY cityHash64(trace_id), trace_id LIMIT ${raw(String(room))}`,
  );
  if (rows.length === 0) return 0;
  return deps.db.transaction(async (tx) => {
    // One tick at a time adds tasks of the project, so two ticks do not both fill the same room.
    const [settings] = await tx
      .select()
      .from(harnessSettings)
      .where(eq(harnessSettings.projectId, projectId))
      .for("update");
    if (!settings?.onSince) return 0;
    const free = await roomIn(tx, settings.onSince);
    if (free <= 0) return 0;
    const added = await tx
      .insert(harnessLiveTasks)
      .values(
        rows
          .slice(0, free)
          .map((row) => ({ projectId, traceId: row.trace_id, day, chosenAt: now })),
      )
      .onConflictDoNothing()
      .returning({ traceId: harnessLiveTasks.traceId });
    return added.length;
  });
}

/** Scores the chosen tasks that have no score of a rule yet. */
async function scoreChosen(
  projectId: string,
  rules: readonly ApprovedRule[],
  engine: JudgeEngine | null,
  deps: LiveScoringDeps,
): Promise<number> {
  const { db } = deps;
  const now = deps.now();
  const isOpen = and(
    eq(harnessLiveTasks.projectId, projectId),
    isNull(harnessLiveTasks.doneAt),
    or(
      isNull(harnessLiveTasks.claimedAt),
      lt(harnessLiveTasks.claimedAt, new Date(now.getTime() - CLAIM_MS)),
    ),
  );
  const ids = db
    .select({ traceId: harnessLiveTasks.traceId })
    .from(harnessLiveTasks)
    .where(isOpen)
    .orderBy(harnessLiveTasks.chosenAt, harnessLiveTasks.traceId)
    .limit(TICK_TASKS);
  const claimed = await db
    .update(harnessLiveTasks)
    .set({ claimedAt: now })
    .where(and(isOpen, inArray(harnessLiveTasks.traceId, ids)))
    .returning({
      traceId: harnessLiveTasks.traceId,
      attempts: harnessLiveTasks.attempts,
      chosenAt: harnessLiveTasks.chosenAt,
    });
  if (claimed.length === 0) return 0;
  const open = new Set<string>();
  const failed = new Set<string>();
  let scores = 0;
  try {
    const traces = await loadScorerTraces(
      projectId,
      claimed.map(({ traceId }) => traceId),
    );
    for (const { scorer } of rules) {
      const own = await tracesOfRule(projectId, scorer, traces, await deps.client());
      const done = await scoredTraceIds(
        scorer.id,
        own.map(({ traceId }) => traceId),
        db,
      );
      const missing = own.filter(({ traceId }) => !done.has(traceId));
      for (let at = 0; at < missing.length; at += JUDGE_BATCH_SIZE) {
        const batch = missing.slice(at, at + JUDGE_BATCH_SIZE);
        const outcomes = await outcomesOf(projectId, scorer, batch, engine, deps);
        const fresh = batch.flatMap((trace, index) => {
          const outcome = outcomes[index];
          if (outcome?.status === "scored") {
            const { traceId, startedAt: traceStartedAt } = trace;
            const judgeReads = readsOf(scorer);
            return [
              {
                ...outcome.score,
                judgeReads,
                scorerId: scorer.id,
                projectId,
                traceId,
                traceStartedAt,
              },
            ];
          }
          if (outcome?.reason === "budget_spent") open.add(trace.traceId);
          if (outcome?.reason === "call_failed") failed.add(trace.traceId);
          return [];
        });
        scores += await insertTraceScores(fresh, db);
      }
    }
  } catch (err) {
    for (const { traceId } of claimed) failed.add(traceId);
    logger.error({ err, project_id: projectId }, "harness_live_scoring_failed");
  }
  for (const { traceId, attempts, chosenAt } of claimed) {
    const tried = attempts + (failed.has(traceId) ? 1 : 0);
    // With the limit used, a task waits a day for room and no longer: tomorrow has tasks of its own.
    const isOld = now.getTime() - chosenAt.getTime() >= DAY_MS;
    const isOver = isOld || tried >= MAX_ATTEMPTS || !(open.has(traceId) || failed.has(traceId));
    await db
      .update(harnessLiveTasks)
      .set({ attempts: tried, claimedAt: null, doneAt: isOver ? now : null })
      .where(and(eq(harnessLiveTasks.projectId, projectId), eq(harnessLiveTasks.traceId, traceId)));
  }
  return scores;
}

/** The tasks that the filter of the rule takes. */
async function tracesOfRule(
  projectId: string,
  scorer: ApprovedRule["scorer"],
  traces: readonly ScorerTrace[],
  client: ClickHouseClient,
): Promise<ScorerTrace[]> {
  if (traces.length === 0 || Object.keys(scorer.filter).length === 0) return [...traces];
  const rows = await chRows<{ trace_id: string }>(
    client,
    ch`SELECT trace_id FROM traces FINAL WHERE project_id = ${projectId}
      AND trace_id IN ${traces.map(({ traceId }) => traceId)}
      AND ${targetConditionCh(projectId, scorer)}`,
  );
  const ids = new Set(rows.map((row) => row.trace_id));
  return traces.filter(({ traceId }) => ids.has(traceId));
}

async function outcomesOf(
  projectId: string,
  scorer: ApprovedRule["scorer"],
  traces: readonly ScorerTrace[],
  engine: JudgeEngine | null,
  { db, now, judge }: LiveScoringDeps,
): Promise<ScoreOutcome[]> {
  if (scorer.kind === "check") return traces.map((trace) => runCheck(scorer.config, trace));
  if (scorer.kind !== "judge" || !engine) {
    return traces.map(() => ({ status: "skipped", reason: "no_engine" }));
  }
  const at = now();
  const most = traces.length * maxJudgeCallUsd(scorer.config, engine);
  if (!(await holdMonth(projectId, most, at, db))) {
    return traces.map(() => ({ status: "skipped", reason: "budget_spent" }));
  }
  let spent = 0;
  try {
    return await judgeTraces(
      projectId,
      scorer.config,
      traces,
      {
        ...judge,
        engine,
        now,
        onSpend: (usd) => {
          spent = usd;
        },
      },
      db,
    );
  } finally {
    await addLiveSpend(projectId, spent - most, at, db);
  }
}

/** Holds money in the monthly limit. False: it does not fit. */
function holdMonth(projectId: string, usd: number, at: Date, db: HarnessDb): Promise<boolean> {
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as HarnessDb;
    await tx
      .select({ id: harnessSettings.projectId })
      .from(harnessSettings)
      .where(eq(harnessSettings.projectId, projectId))
      .for("update");
    const { leftUsd } = await monthBudget(projectId, at, tx);
    if (usd > leftUsd) return false;
    await addLiveSpend(projectId, usd, at, tx);
    return true;
  });
}

async function addLiveSpend(
  projectId: string,
  usd: number,
  at: Date,
  db: HarnessDb,
): Promise<void> {
  await db
    .insert(harnessLiveSpend)
    .values({ projectId, day: at.toISOString().slice(0, 10), usd: Math.max(0, usd) })
    .onConflictDoUpdate({
      target: [harnessLiveSpend.projectId, harnessLiveSpend.day],
      set: { usd: sql`greatest(0, ${harnessLiveSpend.usd} + ${usd})` },
    });
}
