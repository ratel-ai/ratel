import type { ClickHouseClient } from "@clickhouse/client";
import { and, eq, gte, isNotNull, lt } from "drizzle-orm";
import {
  type ChSql,
  ch,
  and as chAnd,
  or as chOr,
  chRows,
  raw,
} from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { wilsonInterval } from "@/lib/readings/stats";
import { sandboxRuns } from "@/lib/views/sandboxes/schema";
import { traceScorers } from "@/lib/views/scorers/schema";
import type { HarnessDb } from "./queries";
import type { HarnessArmResultRow, HarnessRunRow, HarnessShipmentRow } from "./schema";
import type { ArmName, CandidateKind } from "./types";

/**
 * What a run shipped, on live traffic (ADR-0039): the pass rate of the project's own scorers before
 * and after the ship, beside the pass rates that the arms predicted. It is computed on each read
 * from the stored scores, so it calls no model and keeps nothing.
 *
 * With both candidates of a run live, they are one change: before the first, and after the second,
 * against the arm `both`. No later moment separates what each one did.
 */

/** Enough runs after the ship, or this time, whichever comes first. */
export const ENOUGH_RUNS = 20;
const DAY_MS = 86_400_000;
export const WINDOW_MS = 7 * DAY_MS;

export type Tally = { runs: number; passed: number; passRate: number | null };
export type Sides = { before: Tally; after: Tally };
export type TrackVerdict = "better" | "worse" | "not_enough_data";

export type LiveTrack = {
  /** What went live, as the arm that predicted it. */
  arm: Exclude<ArmName, "baseline">;
  /** From when the runs count as after the ship. */
  shippedAt: Date;
  /** The pass rates of the eval. Null: the arm has no score. */
  predicted: { before: number | null; after: number | null };
  /** The scored runs after the ship until now. */
  runs: number;
  /** Null until there are enough runs, or 7 days, and runs on both sides. */
  measured: Sides | null;
  verdict: TrackVerdict;
  /** The verdict in words, with the reason. */
  message: string;
  /** The scorers in the measure: the ones with results on both sides. Empty with no measure. */
  scorers: Array<{ id: string; name: string } & Sides>;
};

export type LiveScores = {
  /** A run passes when each scorer that scored it passed. */
  total: Sides;
  scorers: Array<{ id: string; name: string } & Sides>;
  /** The scored runs after the ship, also with a scorer that has no result from before it. */
  afterAny: number;
};

/** What changed, and the times to compare. */
export type TrackPlan = {
  arm: LiveTrack["arm"];
  before: { from: Date; to: Date };
  after: { from: Date; to: Date };
  /** Set when a prompt went live: only the runs that name this prompt and version count. */
  prompt: { name: string; before: number; after: number } | null;
};

/** `shipments`: each one of the candidates of the run. Null: the run shipped nothing. */
export function trackPlan(
  run: Pick<HarnessRunRow, "promptName" | "baseVersion">,
  shipments: readonly HarnessShipmentRow[],
  now: Date,
): TrackPlan | null {
  const all = shipments.toSorted((a, b) => a.shippedAt.getTime() - b.shippedAt.getTime());
  const last = all.at(-1);
  if (!last) return null;
  const sorted = all.filter(
    (one, at) => !all.slice(at + 1).some(({ candidateId }) => candidateId === one.candidateId),
  );
  // A playbook that ended before the prompt went live is not a part of the change.
  const live = sorted.filter((one) => one === last || !one.endedAt || one.endedAt > last.shippedAt);
  const first = live[0] ?? last;
  const kinds = new Set<CandidateKind>(live.map(({ kind }) => kind));
  // The time that the same playbook was live earlier is not "before".
  const earlier = all.flatMap(({ candidateId, endedAt }) =>
    endedAt && endedAt <= first.shippedAt && live.some((one) => one.candidateId === candidateId)
      ? endedAt.getTime()
      : [],
  );
  const ends = live.flatMap(({ endedAt }) => endedAt?.getTime() ?? []);
  const prompt = live.find(({ kind }) => kind === "prompt");
  return {
    arm: kinds.size === 2 ? "both" : last.kind,
    before: {
      from: new Date(Math.max(first.shippedAt.getTime() - WINDOW_MS, ...earlier)),
      to: first.shippedAt,
    },
    after: {
      from: last.shippedAt,
      to: new Date(Math.min(now.getTime(), last.shippedAt.getTime() + WINDOW_MS, ...ends)),
    },
    prompt:
      prompt && run.promptName !== null && run.baseVersion !== null
        ? { name: run.promptName, before: run.baseVersion, after: prompt.version }
        : null,
  };
}

/** The measure against the prediction. Pure. */
export function trackOf(
  plan: TrackPlan,
  arms: readonly Pick<HarnessArmResultRow, "arm" | "passRate">[],
  scores: LiveScores,
  now: Date,
): LiveTrack {
  const { before, after } = scores.total;
  const rateOf = (arm: ArmName) => arms.find((one) => one.arm === arm)?.passRate ?? null;
  const base = {
    arm: plan.arm,
    shippedAt: plan.after.from,
    predicted: { before: rateOf("baseline"), after: rateOf(plan.arm) },
    runs: after.runs,
  };
  const waiting = (message: string): LiveTrack => ({
    ...base,
    measured: null,
    verdict: "not_enough_data",
    message: `Not enough data. ${message}`,
    scorers: [],
  });
  // A withdrawal or another playbook can end the time before its 7 days.
  const over = plan.after.to < now || now.getTime() - plan.after.from.getTime() >= WINDOW_MS;
  const named = plan.prompt ? " that name the version of this prompt" : "";
  if (after.runs === 0 && scores.afterAny > 0) {
    return waiting(
      `No scorer has a pass or a fail from the 7 days before the ship${named ? `, on runs${named}` : ""}.`,
    );
  }
  if (after.runs < ENOUGH_RUNS && !over) {
    return waiting(
      `${after.runs} of ${ENOUGH_RUNS} scored runs${named} since the ship. The result comes with ${ENOUGH_RUNS} runs or after 7 days.`,
    );
  }
  if (after.runs === 0)
    return waiting(`There are no scored runs${named} from the time after the ship.`);
  const verdict = compared(before, after);
  return {
    ...base,
    measured: scores.total,
    verdict,
    message:
      verdict === "not_enough_data"
        ? "Not enough data to tell better from worse. Chance alone can make this difference."
        : `${verdict === "better" ? "Better" : "Worse"} on live traffic than before the ship.`,
    scorers: scores.scorers,
  };
}

/**
 * Whether two groups of different runs can be told apart: the 95% interval of the difference
 * (Newcombe, from the two Wilson intervals) does not hold 0.
 */
export function compared(before: Tally, after: Tally): TrackVerdict {
  const a = wilsonInterval(before.passed, before.runs);
  const b = wilsonInterval(after.passed, after.runs);
  if (!a || !b) return "not_enough_data";
  const [from, to] = [before.passed / before.runs, after.passed / after.runs];
  const change = to - from;
  if (change - Math.hypot(to - b.low, a.high - from) > 0) return "better";
  if (change + Math.hypot(b.high - to, from - a.low) < 0) return "worse";
  return "not_enough_data";
}

export type TrackDeps = {
  db: HarnessDb;
  now: () => Date;
  scores: (projectId: string, plan: TrackPlan) => Promise<LiveScores>;
};

export function liveTrackDeps(db: HarnessDb = getDb()): TrackDeps {
  return {
    db,
    now: () => new Date(),
    scores: async (projectId, plan) =>
      readLiveScores(projectId, plan, { db, client: await telemetryReadClient() }),
  };
}

const logger = getLogger("harness/track");

/**
 * The track of a run. Null: it shipped nothing. `unavailable`: the scores could not be read, which
 * must not hide the results of the run.
 */
export async function loadLiveTrack(
  run: HarnessRunRow,
  shipments: readonly HarnessShipmentRow[],
  arms: readonly HarnessArmResultRow[],
  deps: TrackDeps,
): Promise<LiveTrack | "unavailable" | null> {
  const now = deps.now();
  const plan = trackPlan(run, shipments, now);
  if (!plan) return null;
  try {
    return trackOf(plan, arms, await deps.scores(run.projectId, plan), now);
  } catch (err) {
    logger.error({ err, project_id: run.projectId, run_id: run.id }, "harness_track_failed");
    return "unavailable";
  }
}

type SideRow = { is_after: number | boolean; runs: number | string; passes: number | string };

/** The pass-or-fail results of both sides from ClickHouse's `scores`. */
export async function readLiveScores(
  projectId: string,
  plan: TrackPlan,
  { db, client }: { db: HarnessDb; client: ClickHouseClient },
): Promise<LiveScores> {
  const [scorers, tests] = await Promise.all([
    db
      .select({ id: traceScorers.id, name: traceScorers.name, updatedAt: traceScorers.updatedAt })
      .from(traceScorers)
      .where(eq(traceScorers.projectId, projectId)),
    // The runs of a sandbox are Ratel's own tests, not live traffic.
    db
      .select({ traceId: sandboxRuns.traceId })
      .from(sandboxRuns)
      .where(
        and(
          eq(sandboxRuns.projectId, projectId),
          isNotNull(sandboxRuns.traceId),
          gte(sandboxRuns.createdAt, new Date(plan.before.from.getTime() - DAY_MS)),
          lt(sandboxRuns.createdAt, plan.after.to),
        ),
      ),
  ]);
  const empty: LiveScores = { total: sidesOf([]), scorers: [], afterAny: 0 };
  // A scorer that changed asks another question, so only its results since then count.
  const sameScorer = chOr(
    ...scorers.map(
      ({ id, updatedAt }) => ch`(scorer_id = ${id} AND trace_started_at >= ${updatedAt})`,
    ),
  );
  if (!sameScorer) return empty;
  const testIds = tests.flatMap(({ traceId }) => traceId ?? []);
  const live = ch`FROM scores FINAL
    WHERE project_id = ${projectId} AND passed IS NOT NULL AND ${sameScorer}
      AND (${sideCondition(projectId, plan, "before")} OR ${sideCondition(projectId, plan, "after")})
      ${testIds.length > 0 ? ch`AND trace_id NOT IN ${testIds}` : raw("")}`;
  const isAfter = ch`trace_started_at >= ${plan.after.from}`;

  const rows = await chRows<SideRow & { scorer_id: string }>(
    client,
    ch`SELECT scorer_id, ${isAfter} AS is_after, toInt64(count()) AS runs,
        toInt64(countIf(passed)) AS passes
      ${live}
      GROUP BY scorer_id, is_after`,
  );
  const measured = scorers.flatMap(({ id, name }) => {
    const sides = sidesOf(rows.filter((row) => row.scorer_id === id));
    return sides.before.runs > 0 && sides.after.runs > 0 ? [{ id, name, ...sides }] : [];
  });
  const afterAny = Math.max(0, ...rows.filter(after).map(({ runs }) => Number(runs)));
  if (measured.length === 0) return { ...empty, afterAny };
  const totals = await chRows<SideRow>(
    client,
    ch`SELECT is_after, toInt64(count()) AS runs, toInt64(countIf(ok)) AS passes
      FROM (
        SELECT trace_id, ${isAfter} AS is_after, min(passed) AS ok
        ${live} AND scorer_id IN ${measured.map(({ id }) => id)}
        GROUP BY trace_id, is_after
      )
      GROUP BY is_after`,
  );
  return { total: sidesOf(totals), scorers: measured, afterAny };
}

function sideCondition(projectId: string, plan: TrackPlan, side: "before" | "after"): ChSql {
  const { from, to } = plan[side];
  const time = ch`trace_started_at >= ${from} AND trace_started_at < ${to}`;
  const { prompt } = plan;
  if (!prompt) return ch`(${time})`;
  const version = String(prompt[side]);
  // The SDK names the version, or ingest matched the text of the prompt (ADR-0030).
  const named = chOr(
    ...["", "inferred_"].map((how) =>
      chAnd(
        ch`attributes[${`ratel.prompt.${how}name`}] = ${prompt.name}`,
        ch`attributes[${`ratel.prompt.${how}version`}] = ${version}`,
      ),
    ),
  );
  return ch`(${time} AND trace_id IN (
    SELECT trace_id FROM spans
    WHERE project_id = ${projectId} AND started_at >= ${from}
      AND started_at < ${new Date(to.getTime() + DAY_MS)} AND ${named ?? raw("false")}))`;
}

function after({ is_after }: SideRow): boolean {
  return Boolean(Number(is_after));
}

function sidesOf(rows: readonly SideRow[]): Sides {
  const tally = (row: SideRow | undefined): Tally => {
    const [runs, passed] = [Number(row?.runs ?? 0), Number(row?.passes ?? 0)];
    return { runs, passed, passRate: runs > 0 ? passed / runs : null };
  };
  return { before: tally(rows.find((row) => !after(row))), after: tally(rows.find(after)) };
}
