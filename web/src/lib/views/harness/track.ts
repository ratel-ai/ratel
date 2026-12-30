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
import { sameScorerCh } from "@/lib/views/scorers/clickhouse-reads";
import { listScorers } from "@/lib/views/scorers/store";
import type { HarnessDb } from "./queries";
import type { HarnessArmResultRow, HarnessLiveTextRow, HarnessRunRow } from "./schema";
import { SURE_Z } from "./thresholds";
import type { ArmName, CandidateKind } from "./types";

/**
 * A text of Harness on live traffic (ADR-0039): the pass rate of the project's own scorers before
 * and after it went live, beside the pass rates that the arms predicted. It calls no model. The look at
 * the live texts (`sight.ts`) keeps the result, and each page and answer shows that one.
 */

/** Enough runs after it went live, or this time, whichever comes first. */
export const ENOUGH_RUNS = 20;
const DAY_MS = 86_400_000;
export const WINDOW_MS = 7 * DAY_MS;

export type Tally = { runs: number; passed: number; passRate: number | null };
export type Sides = { before: Tally; after: Tally };
/** `no_change`: there are enough tasks, and chance alone can make the difference. */
export type TrackVerdict = "better" | "no_change" | "worse" | "not_enough_data";
/** A time that a candidate was live, shipped or copied. */
export type LiveTime = Pick<HarnessLiveTextRow, "kind" | "how" | "version" | "liveAt" | "endedAt">;

type ScorerSides = Array<{ id: string; name: string } & Sides>;
/** The result of the comparison as the live text keeps it. */
export type KeptSides = Sides & { scorers?: ScorerSides };
export type KeptTime = LiveTime & Pick<HarnessLiveTextRow, "verdict" | "sides" | "comparedAt">;

export type LiveTrack = {
  /** What went live, as the arm that predicted it. */
  arm: CandidateKind;
  /** From when the runs count as after. */
  liveAt: Date;
  /** The pass rates of the eval. Null: the arm has no score. */
  predicted: { before: number | null; after: number | null };
  /** The scored runs since then. */
  runs: number;
  /** Null until there are enough runs, or 7 days, and runs on both sides. */
  measured: Sides | null;
  verdict: TrackVerdict;
  /** The verdict in words, with the reason. */
  message: string;
  /** The scorers in the measure: the ones with results on both sides. Empty with no measure. */
  scorers: ScorerSides;
};

export type LiveScores = {
  /** A run passes when each scorer that scored it passed. */
  total: Sides;
  scorers: ScorerSides;
  /** The scored runs after it, also with a scorer that has no result from before it. */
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

/** `times`: each time that the candidate of the run went live. Null: it never did. */
export function trackPlan(
  run: Pick<HarnessRunRow, "promptName" | "baseVersion">,
  times: readonly LiveTime[],
  now: Date,
): TrackPlan | null {
  const all = times.toSorted((a, b) => a.liveAt.getTime() - b.liveAt.getTime());
  const last = all.at(-1);
  if (!last) return null;
  const { kind, how, version, liveAt, endedAt } = last;
  // The time that the same playbook was live earlier is not "before".
  const earlier = all.slice(0, -1).flatMap((one) => one.endedAt?.getTime() ?? []);
  return {
    arm: kind,
    before: {
      from: new Date(Math.max(liveAt.getTime() - WINDOW_MS, ...earlier)),
      to: liveAt,
    },
    after: {
      from: liveAt,
      to: new Date(
        Math.min(now.getTime(), liveAt.getTime() + WINDOW_MS, endedAt?.getTime() ?? Infinity),
      ),
    },
    prompt:
      // The agent does not read a copied prompt from the Catalog, so no trace names its version.
      kind === "prompt" &&
      how === "shipped" &&
      run.promptName !== null &&
      run.baseVersion !== null &&
      version !== null
        ? { name: run.promptName, before: run.baseVersion, after: version }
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
    liveAt: plan.after.from,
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
      `No scorer has a pass or a fail from the 7 days before it went live${named ? `, on runs${named}` : ""}. A scorer that changed counts from its change on.`,
    );
  }
  if (after.runs < ENOUGH_RUNS && !over) {
    return waiting(
      `${after.runs} of ${ENOUGH_RUNS} scored runs${named} since it went live. The result comes with ${ENOUGH_RUNS} runs or after 7 days.`,
    );
  }
  if (after.runs === 0)
    return waiting(`There are no scored runs${named} from the time after it went live.`);
  // Each look before the end is one more chance to be wrong, so it needs a clearer difference.
  const verdict = compared(before, after, over ? undefined : SURE_Z);
  return {
    ...base,
    measured: scores.total,
    verdict,
    message: verdictText(verdict),
    scorers: scores.scorers,
  };
}

function verdictText(verdict: TrackVerdict): string {
  return verdict === "better" || verdict === "worse"
    ? `${verdict === "better" ? "Better" : "Worse"} on live traffic than before it went live.`
    : "No clear change on live traffic. Chance alone can make this difference.";
}

/**
 * Whether two groups of different runs can be told apart: the 95% interval of the difference
 * (Newcombe, from the two Wilson intervals) does not hold 0. `z`: another interval than 95%.
 */
export function compared(before: Tally, after: Tally, z?: number): TrackVerdict {
  const a = wilsonInterval(before.passed, before.runs, z);
  const b = wilsonInterval(after.passed, after.runs, z);
  if (!a || !b) return "not_enough_data";
  const [from, to] = [before.passed / before.runs, after.passed / after.runs];
  const change = to - from;
  if (change - Math.hypot(to - b.low, a.high - from) > 0) return "better";
  if (change + Math.hypot(b.high - to, from - a.low) < 0) return "worse";
  return "no_change";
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
 * The track of a run. Null: nothing of it went live. `unavailable`: the scores could not be read, which
 * must not hide the results of the run.
 */
export async function loadLiveTrack(
  run: HarnessRunRow,
  times: readonly LiveTime[],
  arms: readonly HarnessArmResultRow[],
  deps: TrackDeps,
): Promise<LiveTrack | "unavailable" | null> {
  const now = deps.now();
  const plan = trackPlan(run, times, now);
  if (!plan) return null;
  try {
    return trackOf(plan, arms, await deps.scores(run.projectId, plan), now);
  } catch (err) {
    logger.error({ err, project_id: run.projectId, run_id: run.id }, "harness_track_failed");
    return "unavailable";
  }
}

/**
 * The track as the page and MCP show it: the kept result, which the history and the status tell too. So
 * two texts of one page never have two results. Until a look kept one, it says what is missing.
 */
export async function loadShownTrack(
  run: HarnessRunRow,
  times: readonly KeptTime[],
  arms: readonly HarnessArmResultRow[],
  deps: TrackDeps,
): Promise<LiveTrack | "unavailable" | null> {
  const last = times.toSorted((a, b) => a.liveAt.getTime() - b.liveAt.getTime()).at(-1);
  if (!last) return null;
  const { kind, liveAt, verdict, sides, comparedAt } = last;
  if (sides && verdict && verdict !== "not_enough_data") {
    const rateOf = (arm: ArmName) => arms.find((one) => one.arm === arm)?.passRate ?? null;
    return {
      arm: kind,
      liveAt,
      predicted: { before: rateOf("baseline"), after: rateOf(kind) },
      runs: sides.after.runs,
      measured: { before: sides.before, after: sides.after },
      verdict,
      message: verdictText(verdict),
      scorers: sides.scorers ?? [],
    };
  }
  const track = await loadLiveTrack(run, times, arms, deps);
  if (!track || track === "unavailable" || track.verdict === "not_enough_data") return track;
  return {
    ...track,
    measured: null,
    verdict: "not_enough_data",
    message: comparedAt
      ? "Not enough data. There were too few scored runs when the comparison ended."
      : `${track.runs} scored runs since it went live. Ratel compares them in a few minutes.`,
    scorers: [],
  };
}

/** The traces of the sandbox runs in this time: they are Ratel's own tests, not live traffic. */
export async function testTraces(
  projectId: string,
  from: Date,
  to: Date,
  db: HarnessDb,
): Promise<string[]> {
  const rows = await db
    .select({ traceId: sandboxRuns.traceId })
    .from(sandboxRuns)
    .where(
      and(
        eq(sandboxRuns.projectId, projectId),
        isNotNull(sandboxRuns.traceId),
        // A run can start before midnight and its trace after it.
        gte(sandboxRuns.createdAt, new Date(from.getTime() - DAY_MS)),
        lt(sandboxRuns.createdAt, to),
      ),
    );
  return rows.flatMap(({ traceId }) => traceId ?? []);
}

type SideRow = { is_after: number | boolean; runs: number | string; passes: number | string };

/** The pass-or-fail results of both sides from ClickHouse's `scores`. */
export async function readLiveScores(
  projectId: string,
  plan: TrackPlan,
  { db, client }: { db: HarnessDb; client: ClickHouseClient },
): Promise<LiveScores> {
  const [scorers, tests] = await Promise.all([
    listScorers(projectId, db),
    testTraces(projectId, plan.before.from, plan.after.to, db),
  ]);
  const empty: LiveScores = { total: sidesOf([]), scorers: [], afterAny: 0 };
  const sameScorer = sameScorerCh(scorers);
  if (!sameScorer) return empty;
  const live = ch`FROM scores FINAL
    WHERE project_id = ${projectId} AND passed IS NOT NULL AND ${sameScorer}
      AND (${sideCondition(projectId, plan, "before")} OR ${sideCondition(projectId, plan, "after")})
      ${tests.length > 0 ? ch`AND trace_id NOT IN ${tests}` : raw("")}`;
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
