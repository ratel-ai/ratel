import type { ClickHouseClient } from "@clickhouse/client";
import { and, asc, eq, isNull, lte, or, type SQL, sql } from "drizzle-orm";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { chTime } from "@/lib/platform/clickhouse/write";
import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { notOnHold } from "@/lib/platform/org-hold/sql";
import { providersForProject } from "@/lib/platform/provider-routing";
import { CLOSED_SINCE_SLACK_MS } from "@/lib/readings/trace-signals/sweep";
import { settledBefore } from "@/lib/synthesis/traces/summary-refresh";
import type { EvalDb } from "@/lib/views/eval-gate/runs";
import { runCheck } from "./check";
import {
  lastSweepPositionsCh,
  type SweepCursor,
  sweepSliceCh,
  tracesOfTasksCh,
} from "./clickhouse-reads";
import { readsOf } from "./config";
import { JUDGE_BATCH_SIZE, type JudgeDeps, judgeTraces, resolveJudgeEngine } from "./judge";
import { openRunTraces, scorePresetTraces } from "./preset";
import { inSample } from "./sample";
import { traceScorers } from "./schema";
import {
  insertTraceScores,
  type NewTraceScore,
  type ScorerDb,
  scoredTraceIds,
  scorersOf,
} from "./store";
import { loadScorerTraces, rowsOf } from "./traces";
import type { ScoreOutcome, Scorer, ScorerTrace } from "./types";

type Db = ReturnType<typeof getDb>;

export interface SweepOptions {
  /** Trace summaries read per scorer and batch. */
  batchSize?: number;
  /** Wall-clock the whole sweep may spend before it yields to the next tick. */
  timeBudgetMs?: number;
  /** A trace is taken when its summary did not change for this long. */
  settleMs?: number;
  now?: () => number;
  judge?: JudgeDeps;
}

/** The traces of one scorer that got no judge result because the daily budget is spent. */
export interface BudgetSkip {
  projectId: string;
  scorerId: string;
  traces: number;
}

export interface SweepResult {
  scorers: number;
  tracesScanned: number;
  scoresWritten: number;
  /** Matching, sampled traces that got no result (a missing attribute, for example). */
  skipped: number;
  failedScorers: number;
  budgetSkips: BudgetSkip[];
  /** Every scorer reached the end of the settled traces. */
  caughtUp: boolean;
  /** Another tick held the advisory lock. */
  lockContended: boolean;
}

interface Batch {
  scanned: number;
  /** More settled traces may be left. */
  more: boolean;
  written: number;
  skipped: number;
  /** Judge only: what the model has to answer, after the transaction. */
  toJudge: ScorerTrace[];
  /** Judge only: the cursor before the batch, and how often the batch was asked without an answer. */
  from: { cursorAt: string; cursorTraceId: string; attempts: number };
}

export const SWEEP_BATCH_SIZE = 500;
export const SWEEP_TIME_BUDGET_MS = 20_000;
/** Under one 60-second tick, so a trace is scored within about two ticks of its last span. */
export const SWEEP_SETTLE_MS = 45_000;
/**
 * How often a judge asks for one batch that gets no answer at all, before its traces are given up.
 * The wait between two attempts doubles from a minute to an hour, so this is about 19 hours.
 */
export const MAX_JUDGE_ATTEMPTS = 24;
/**
 * How long a preset waits at a trace whose run is still open: its cursor stays before the trace, so
 * the trace is scored once the run closes. After this the trace is passed with the reason
 * `run_still_open` in the log, and the scorer goes on.
 */
export const OPEN_RUN_HOLD_MS = 3_600_000;
const FIRST_RETRY_MS = 60_000;
const LAST_RETRY_MS = 3_600_000;
/** Arbitrary but stable; only this sweep takes it. */
const SWEEP_ADVISORY_LOCK_KEY = 823_100_124;

const NO_ATTEMPTS = { judgeAttempts: 0, judgeRetryAt: null };
const UNASKED_OR_FAILED: ReadonlySet<string> = new Set([
  "call_failed",
  "no_content",
  "budget_spent",
]);
const EMPTY_BATCH: Batch = {
  scanned: 0,
  more: false,
  written: 0,
  skipped: 0,
  toJudge: [],
  from: { cursorAt: "", cursorTraceId: "", attempts: 0 },
};

const logger = getLogger("scorers/sweep");

/**
 * Score the settled traces each enabled scorer has not read yet. Each scorer has its own
 * `(updated_at, trace_id)` cursor over the trace summaries (ClickHouse's `traces`), so a new scorer starts at its
 * creation. A check's results commit with the cursor. A judge's cursor commits before its calls, so
 * no transaction is open during one, and no two ticks pay for the same trace; a crash in between
 * loses at most one batch of results. A batch whose every call fails puts the cursor back and is
 * asked again later, up to `MAX_JUDGE_ATTEMPTS` times; without an engine a judge does not move. A
 * result is unique per scorer and trace, so a repeated tick or
 * a summary written again adds nothing. Scorers take turns, one batch each, so a busy project does
 * not hold up the others. A scorer of tasks waits at the traces whose turns have no task yet.
 */
export async function sweepScorers(
  options: SweepOptions = {},
  db: Db = getDb(),
): Promise<SweepResult> {
  const batchSize = options.batchSize ?? SWEEP_BATCH_SIZE;
  const timeBudgetMs = options.timeBudgetMs ?? SWEEP_TIME_BUDGET_MS;
  const settleMs = options.settleMs ?? SWEEP_SETTLE_MS;
  const now = options.now ?? Date.now;
  const startedAt = now();
  const result: SweepResult = {
    scorers: 0,
    tracesScanned: 0,
    scoresWritten: 0,
    skipped: 0,
    failedScorers: 0,
    budgetSkips: [],
    caughtUp: false,
    lockContended: false,
  };

  // Each project's judge asks its organization's decision vendor (ADR-0034): read once per sweep.
  const judges = new Map<string, JudgeDeps>();
  const judgeOf = async (projectId: string): Promise<JudgeDeps> => {
    const known = judges.get(projectId);
    if (known) return known;
    const given = options.judge ?? {};
    const judge =
      given.engine === undefined
        ? {
            ...given,
            engine: resolveJudgeEngine((await providersForProject(projectId)).decisions),
          }
        : given;
    judges.set(projectId, judge);
    return judge;
  };
  const active = await activeScorers(db, new Date(startedAt));
  let pending: Scorer[] = [];
  for (const scorer of active) {
    try {
      if (scorer.kind !== "judge" || (await judgeOf(scorer.projectId)).engine !== null) {
        pending.push(scorer);
      }
    } catch (err) {
      // The routing port failed for this project: the next tick tries it again, the others go on.
      result.failedScorers += 1;
      logger.error(
        { err, project_id: scorer.projectId, scorer_id: scorer.id },
        "scorer judge routing failed",
      );
    }
  }
  result.scorers = pending.length;
  pending = await withTracesToRead(pending, settleMs, db);
  while (pending.length > 0) {
    const behind: Scorer[] = [];
    for (const scorer of pending) {
      if (now() - startedAt >= timeBudgetMs) return result;
      try {
        const batch = await db.transaction((tx) => sweepOneBatch(tx, scorer, batchSize, settleMs));
        if (batch === null) return { ...result, lockContended: true };
        result.tracesScanned += batch.scanned;
        result.scoresWritten += batch.written;
        result.skipped += batch.skipped;
        const answered = await judgeBatch(
          scorer,
          batch,
          await judgeOf(scorer.projectId),
          result,
          db,
          now,
        );
        if (batch.more && answered) behind.push(scorer);
      } catch (err) {
        // The next tick tries this scorer again from its cursor; the others go on now.
        result.failedScorers += 1;
        logger.error(
          { err, project_id: scorer.projectId, scorer_id: scorer.id },
          "scorer batch failed",
        );
      }
    }
    pending = behind;
  }
  return { ...result, caughtUp: true };
}

/**
 * The scorers with a trace after their cursor that they can take now, in the same order. A slice of
 * ClickHouse costs some 10 ms whether it is empty or not, so thousands of scorers with nothing to
 * read would spend the whole budget of each tick, and the scorers after them would never get a turn.
 */
async function withTracesToRead(scorers: Scorer[], settleMs: number, db: Db): Promise<Scorer[]> {
  if (scorers.length === 0) return scorers;
  const ids = sql`(${sql.join(
    [...new Set(scorers.map(({ projectId }) => projectId))].map((id) => sql`${id}::uuid`),
    sql`, `,
  )})`;
  const projects = rowsOf<{ projectId: string; placed: string | null; settled: string }>(
    await db.execute(sql`
      select p.id as "projectId", ${chTime(placedBefore(sql`p.id`))} as placed,
        ${chTime(settledBefore(settleMs))} as settled
      from projects p where p.id in ${ids}`),
  );
  const cursors = new Map(
    rowsOf<{ id: string; at: string; traceId: string }>(
      await db.execute(sql`
        select c.id, to_char(c.cursor_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') as at,
          c.cursor_trace_id as "traceId"
        from trace_scorers c where c.enabled and c.project_id in ${ids}`),
    ).map((row) => [row.id, row]),
  );
  const last = await lastSweepPositionsCh(
    await telemetryReadClient(),
    projects,
    projects[0]?.settled ?? "1970-01-01 00:00:00",
  );
  return scorers.filter((scorer) => {
    const cursor = cursors.get(scorer.id);
    const position = last.get(scorer.projectId)?.[scorer.tasks ? "placed" : "settled"];
    if (!cursor || !position) return false;
    const [at, traceId] = position;
    return at > cursor.at || (at === cursor.at && traceId > cursor.traceId);
  });
}

/** One transaction: claim the lock, read a slice of summaries, score, advance the cursor. */
async function sweepOneBatch(
  tx: ScorerDb & EvalDb,
  scorer: Scorer,
  batchSize: number,
  settleMs: number,
): Promise<Batch | null> {
  const [lock] = rowsOf<{ locked: boolean }>(
    await tx.execute(
      sql`select pg_try_advisory_xact_lock(${SWEEP_ADVISORY_LOCK_KEY}::bigint) as locked`,
    ),
  );
  if (lock?.locked !== true) return null;

  const slice = await sliceOf(await telemetryReadClient(), tx, scorer, batchSize, settleMs);
  const sampled = slice.filter(
    (row) => row.matches && inSample(scorer.id, row.trace_id, scorer.sampleRate),
  );
  // A judge takes a few traces at a time: the cursor stops at the last one it takes.
  const overflow = scorer.kind === "judge" ? sampled.at(JUDGE_BATCH_SIZE) : undefined;
  // A preset stops before the first trace whose run is still open, for `OPEN_RUN_HOLD_MS`.
  const held = scorer.kind === "preset" ? await heldAt(scorer, sampled, tx) : undefined;
  const stop = overflow ?? held;
  const taken = stop ? slice.slice(0, slice.indexOf(stop)) : slice;
  const last = taken.at(-1);
  if (!last) return EMPTY_BATCH;

  const chosen = stop ? sampled.slice(0, sampled.indexOf(stop)) : sampled;
  const traces = await loadScorerTraces(
    scorer.projectId,
    chosen.map((row) => row.trace_id),
    tx,
  );
  // clickhouse-write: the sweep's cursor and retry columns, which the copy leaves out.
  await tx
    .update(traceScorers)
    .set({ cursorAt: last.updated_at, cursorTraceId: last.trace_id })
    .where(eq(traceScorers.id, scorer.id));
  const batch = {
    from: {
      cursorAt: last.cursor_at,
      cursorTraceId: last.cursor_trace_id,
      attempts: last.judge_attempts,
    },
    scanned: taken.length,
    more: overflow !== undefined || (held === undefined && slice.length === batchSize),
  };
  if (scorer.kind === "judge") {
    const done = await scoredTraceIds(
      scorer.id,
      traces.map((trace) => trace.traceId),
      tx,
    );
    const toJudge = traces.filter((trace) => !done.has(trace.traceId));
    return { ...batch, written: 0, skipped: 0, toJudge };
  }
  const outcomes =
    scorer.kind === "preset"
      ? await scorePresetTraces(scorer.projectId, scorer.config, traces, scorer.tasks ?? [], tx)
      : traces.map((trace) => runCheck(scorer.config, trace));
  const scores = scoresOf(scorer, traces, outcomes);
  const written = await insertTraceScores(scores, tx);
  return { ...batch, written, skipped: traces.length - scores.length, toJudge: [] };
}

type SliceRow = {
  trace_id: string;
  updated_at: string;
  matches: boolean;
  cursor_at: string;
  cursor_trace_id: string;
  judge_attempts: number;
  recent: boolean;
};

/**
 * The slice (ADR-0025): the scorer's cursor, the clock and the bounds are read in Postgres (in the
 * sweep's transaction), the traces in ClickHouse, then the scorer's tasks from ClickHouse's
 * `trace_tasks` for the traces of the slice only (RTL-2285).
 */
async function sliceOf(
  client: ClickHouseClient,
  tx: ScorerDb,
  scorer: Scorer,
  batchSize: number,
  settleMs: number,
): Promise<SliceRow[]> {
  const [cursor] = rowsOf<
    SweepCursor & { cursorAtText: string; judgeAttempts: number; placed: string | null }
  >(
    await tx.execute(sql`
      select ${chTime(sql`c.cursor_at`)} as "cursorAt", c.cursor_at::text as "cursorAtText",
        c.cursor_trace_id as "cursorTraceId", c.judge_attempts as "judgeAttempts",
        ${chTime(sql`c.created_at`)} as "createdAt", ${chTime(sql`now()`)} as "now",
        ${chTime(settledBefore(settleMs))} as "settled",
        ${scorer.tasks ? chTime(placedBefore(scorer.projectId)) : sql`null`} as "placed"
      from trace_scorers c
      where c.id = ${scorer.id} and c.enabled`),
  );
  if (!cursor) return [];
  const rows = await sweepSliceCh(
    client,
    scorer.projectId,
    scorer.filter,
    { ...cursor, placed: scorer.tasks ? cursor.placed : undefined },
    OPEN_RUN_HOLD_MS,
    batchSize,
  );
  let inTasks: Set<string> | null = null;
  if (scorer.tasks) {
    const candidates = rows.filter((row) => row.matches).map((row) => row.trace_id);
    inTasks = await tracesOfTasksCh(client, scorer.projectId, scorer.tasks, candidates);
  }
  return rows.map((row) => ({
    trace_id: row.trace_id,
    updated_at: row.updated_at,
    recent: row.recent,
    matches: row.matches && (inTasks === null || inTasks.has(row.trace_id)),
    cursor_at: cursor.cursorAtText,
    cursor_trace_id: cursor.cursorTraceId,
    judge_attempts: cursor.judgeAttempts,
  }));
}

/**
 * The first sampled trace whose run of the scorer's tasks is still open, while it is recent: the
 * cursor waits before it. An older one is passed, and the log says so (`run_still_open`).
 */
async function heldAt<Row extends { trace_id: string; recent: boolean }>(
  scorer: Scorer,
  sampled: readonly Row[],
  db: EvalDb,
): Promise<Row | undefined> {
  const open = await openRunTraces(
    scorer.projectId,
    sampled.map((row) => row.trace_id),
    scorer.tasks ?? [],
    db,
  );
  if (open.size === 0) return undefined;
  const passed = sampled.filter((row) => open.has(row.trace_id) && !row.recent);
  const held = sampled.find((row) => open.has(row.trace_id) && row.recent);
  const counted = held
    ? passed.filter((row) => sampled.indexOf(row) < sampled.indexOf(held))
    : passed;
  if (counted.length > 0)
    logger.info(
      { project_id: scorer.projectId, scorer_id: scorer.id, traces: counted.length },
      "run_still_open: preset passed traces whose run stayed open",
    );
  return held;
}

/**
 * Up to when a trace's turn has its task, if it belongs to one: a signal run writes the task of
 * each turn that closed before it (`trace_turns.workflow_id`). Null, so nothing, before the first.
 */
function placedBefore(projectId: string | SQL) {
  return sql`(
    select max(least(r.window_end, r.ledger_through)) - ${sql.raw(String(CLOSED_SINCE_SLACK_MS))} * interval '1 millisecond'
    from trace_signal_runs r
    where r.project_id = ${projectId} and r.status = 'completed')`;
}

/** Judge a claimed batch and store its results. False when the batch is to be asked again. */
async function judgeBatch(
  scorer: Scorer,
  { toJudge: traces, from }: Batch,
  deps: JudgeDeps,
  result: SweepResult,
  db: Db,
  now: () => number,
): Promise<boolean> {
  if (scorer.kind !== "judge" || traces.length === 0) return true;
  let outcomes: ScoreOutcome[];
  try {
    outcomes = await judgeTraces(scorer.projectId, scorer.config, traces, deps, db);
  } catch (err) {
    await askAgain(scorer, from, now(), db);
    throw err;
  }
  const scores = scoresOf(scorer, traces, outcomes);
  result.scoresWritten += await insertTraceScores(scores, db);

  const reasons = outcomes.map((outcome) => (outcome.status === "skipped" ? outcome.reason : null));
  const unanswered =
    reasons.includes("call_failed") &&
    reasons.every((reason) => reason !== null && UNASKED_OR_FAILED.has(reason));
  const again = unanswered && (await askAgain(scorer, from, now(), db));
  // clickhouse-write: the sweep's cursor and retry columns, which the copy leaves out.
  if (!unanswered && from.attempts > 0)
    await db.update(traceScorers).set(NO_ATTEMPTS).where(eq(traceScorers.id, scorer.id));
  if (!again) result.skipped += traces.length - scores.length;

  const unpaid = reasons.filter((reason) => reason === "budget_spent").length;
  if (unpaid > 0) {
    const known = result.budgetSkips.find((skip) => skip.scorerId === scorer.id);
    if (known) known.traces += unpaid;
    else
      result.budgetSkips.push({ projectId: scorer.projectId, scorerId: scorer.id, traces: unpaid });
  }
  // An engine that is down is asked again on a later tick, not for the whole backlog now.
  return !unanswered;
}

/** Put the cursor back before a batch that got no answer. False after its last attempt: it is given up. */
async function askAgain(
  scorer: Scorer,
  from: Batch["from"],
  now: number,
  db: Db,
): Promise<boolean> {
  const attempts = from.attempts + 1;
  // clickhouse-write: the sweep's cursor and retry columns, which the copy leaves out.
  if (attempts >= MAX_JUDGE_ATTEMPTS) {
    await db.update(traceScorers).set(NO_ATTEMPTS).where(eq(traceScorers.id, scorer.id));
    logger.error(
      { project_id: scorer.projectId, scorer_id: scorer.id, attempts },
      "judge batch given up",
    );
    return false;
  }
  const waitMs = Math.min(LAST_RETRY_MS, FIRST_RETRY_MS * 2 ** (attempts - 1));
  await db
    .update(traceScorers)
    .set({
      cursorAt: from.cursorAt,
      cursorTraceId: from.cursorTraceId,
      judgeAttempts: attempts,
      judgeRetryAt: new Date(now + waitMs),
    })
    // Never forward: another tick may have put it further back.
    .where(
      and(
        eq(traceScorers.id, scorer.id),
        sql`(${traceScorers.cursorAt}, ${traceScorers.cursorTraceId}) > (${from.cursorAt}::timestamptz, ${from.cursorTraceId})`,
      ),
    );
  return true;
}

function scoresOf(
  scorer: Scorer,
  traces: readonly ScorerTrace[],
  outcomes: readonly ScoreOutcome[],
): NewTraceScore[] {
  return traces.flatMap((trace, index) => {
    const outcome = outcomes[index];
    if (outcome?.status !== "scored") return [];
    return {
      ...outcome.score,
      judgeReads: readsOf(scorer),
      scorerId: scorer.id,
      projectId: scorer.projectId,
      traceId: trace.traceId,
      traceStartedAt: trace.startedAt,
    };
  });
}

/** The enabled scorers, but those that wait, the one furthest behind first. */
async function activeScorers(db: Db, now: Date): Promise<Scorer[]> {
  const rows = await db
    .select()
    .from(traceScorers)
    .where(
      and(
        eq(traceScorers.enabled, true),
        notOnHold(traceScorers.projectId),
        or(isNull(traceScorers.judgeRetryAt), lte(traceScorers.judgeRetryAt, now)),
      ),
    )
    .orderBy(asc(traceScorers.cursorAt), asc(traceScorers.id));
  return scorersOf(rows, db);
}
