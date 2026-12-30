import { type AnalyzeOptions, analyzeProblems, detectInstances } from "../analyze";
import { toolBaselines } from "../baselines";
import type { Cause } from "../contrast";
import { detectRunEndings } from "../detect-ending";
import { detectContextGrowth, detectTruncatedAnswers } from "../detect-model";
import { detectHiddenErrors } from "../detect-result";
import { detectNoAnswerRuns, detectTimeLimitCut } from "../detect-run";
import { detectInWindow } from "../detect-window";
import { groupErrors } from "../errors";
import { detectFixedSteps } from "../fixed-steps";
import { detectModelRoute } from "../model-route";
import { detectNeverWorks } from "../never-works";
import { type ProblemThresholds, resolveProblemThresholds } from "../thresholds";
import { buildTimelines } from "../timeline";
import {
  type Problem,
  type ProblemInstance,
  type ProblemKind,
  type SessionTimeline,
  WINDOW_PROBLEM_KINDS,
} from "../types";
import { type WaitCheck, waitingTools } from "../waits";
import type { BenchWindow } from "./cases";

/**
 * The bench's score, per kind: precision and recall of issue against no
 * issue, whether the fault was found at its step (exactly, and within one
 * step), and whether the cause named is the one planted.
 *
 * - Per-session kinds are read from the rules' own output (`detectInstances`,
 *   and `groupErrors` for errors and bursts), session by session, on the
 *   session windows. A kind reported in a session that should not report it
 *   is a false positive; a look-alike reporting what it resembles is one too.
 * - Window kinds are read as the page shows them (`analyzeProblems` with the
 *   evidence check), window by window: found when the issue is listed about
 *   the planted tool; any other window issue listed is a false positive,
 *   in every window of the bench. Their steps come from the window detectors'
 *   occurrences.
 */

export interface KindScore {
  kind: ProblemKind;
  /** Faults planted (sessions, or windows for window kinds). */
  faults: number;
  truePositives: number;
  /** Planted faults of this kind that were found: what the step is scored on. */
  faultsFound: number;
  falsePositives: number;
  falseNegatives: number;
  /** Of the faults found, those whose occurrence holds the planted step. */
  stepExact: number;
  /** ...or a step next to it. */
  stepNear: number;
  /** Of the faults found, those with the planted cause; of the faults with no planted cause, those where none was named. */
  causeRight: number;
  /** Faults the cause is scored on. */
  causeScored: number;
  /**
   * The root cause the contrast search names (`Problem.cause`): of the issues
   * with a planted one, those it names; of the issues spread at random, those
   * where it names none.
   */
  rootRight: number;
  rootScored: number;
}

export interface BenchScore {
  all: KindScore[];
  heldOut: KindScore[];
  /** What went wrong, one line each, for the handoff. */
  misses: string[];
}

const ratio = (part: number, whole: number): number | null => (whole > 0 ? part / whole : null);
export const precisionOf = (s: KindScore) =>
  ratio(s.truePositives, s.truePositives + s.falsePositives);
export const recallOf = (s: KindScore) =>
  ratio(s.truePositives, s.truePositives + s.falseNegatives);
export const stepOf = (s: KindScore) => ratio(s.stepExact, s.faultsFound);
export const nearOf = (s: KindScore) => ratio(s.stepNear, s.faultsFound);
export const causeOf = (s: KindScore) => ratio(s.causeRight, s.causeScored);
export const rootOf = (s: KindScore) => ratio(s.rootRight, s.rootScored);

/** A found cause as a planted one is written: `<kind>:<value>`. */
export function causeLabel(cause: Cause | null | undefined): string | null {
  if (!cause) return null;
  switch (cause.kind) {
    case "segment":
    case "model":
    case "release":
      return `${cause.kind}:${cause.value}`;
    case "tool":
    case "before":
      return `${cause.kind}:${cause.toolId}`;
    case "tool_calls":
    case "tool_count":
      return `${cause.kind}:${cause.toolId}>=${cause.calls}`;
    case "calls":
    case "input":
      return `${cause.kind}>=${cause.calls}`;
    // The threshold is searched, not planted: the kind alone is scored.
    case "tool_time":
    case "model_time":
      return cause.kind;
  }
}

function scoreRoot(
  window: BenchWindow,
  problem: Problem | undefined,
  planted: string | null,
  score: KindScore,
  misses: string[],
): void {
  score.rootScored += 1;
  const named = causeLabel(problem?.cause?.cause);
  if (problem && named === planted) score.rootRight += 1;
  else
    misses.push(
      `${window.id}: ${problem?.kind ?? "issue"} ${problem ? `root cause ${named ?? "none"}` : "not listed"}, planted ${planted ?? "none"}`,
    );
}

const SESSION_KINDS: readonly ProblemKind[] = [
  "error_group",
  "error_burst",
  "retry_while_failing",
  "repeated_call",
  "call_circle",
  "slow_call",
  "large_arguments",
  "search_run",
  "guessed_tool",
  "ended_on_failure",
];

function blank(kind: ProblemKind): KindScore {
  return {
    kind,
    faults: 0,
    truePositives: 0,
    faultsFound: 0,
    falsePositives: 0,
    falseNegatives: 0,
    stepExact: 0,
    stepNear: 0,
    causeRight: 0,
    causeScored: 0,
    rootRight: 0,
    rootScored: 0,
  };
}

/** What a session reports, by kind: the tools and the events of each occurrence. */
interface Reported {
  tools: Set<string>;
  events: Set<string>;
}

function sessionReports(
  timelines: readonly SessionTimeline[],
  windowMs: number,
  t: ProblemThresholds,
): Map<string, Map<ProblemKind, Reported>> {
  const out = new Map<string, Map<ProblemKind, Reported>>();
  const add = (
    sessionId: string,
    kind: ProblemKind,
    tools: readonly string[],
    events: string[],
  ) => {
    const byKind = out.get(sessionId) ?? new Map<ProblemKind, Reported>();
    out.set(sessionId, byKind);
    const entry = byKind.get(kind) ?? { tools: new Set<string>(), events: new Set<string>() };
    byKind.set(kind, entry);
    for (const tool of tools) entry.tools.add(tool);
    for (const event of events) entry.events.add(event);
  };
  for (const instance of detectInstances(timelines, t))
    add(instance.sessionId, instance.kind, instance.toolIds, [
      ...(instance.eventIds ?? [instance.eventId]),
    ]);
  const timelineOf = new Map(timelines.map((timeline) => [timeline.sessionId, timeline]));
  for (const group of groupErrors(timelines, windowMs, t)) {
    for (const sessionId of group.sessionIds) {
      const failed = (timelineOf.get(sessionId)?.calls ?? []).filter(
        (call) => call.outcome === "error" && call.toolId === group.toolId,
      );
      add(
        sessionId,
        "error_group",
        [group.toolId],
        failed.map((call) => call.eventId),
      );
    }
    for (const incident of group.incidents) {
      for (const sessionId of incident.sessionIds) {
        const failed = (timelineOf.get(sessionId)?.calls ?? []).filter(
          (call) =>
            call.outcome === "error" &&
            call.toolId === group.toolId &&
            call.at >= incident.startAt &&
            call.at <= incident.endAt,
        );
        add(
          sessionId,
          "error_burst",
          [group.toolId],
          failed.map((call) => call.eventId),
        );
      }
    }
  }
  return out;
}

/** The position of each step (call or search) of a session, by event id. */
function positions(timeline: SessionTimeline | undefined): Map<string, number> {
  const out = new Map<string, number>();
  timeline?.steps.forEach((step, index) => {
    out.set(step.kind === "call" ? step.call.eventId : step.search.eventId, index);
  });
  return out;
}

function scoreSessions(
  window: BenchWindow,
  t: ProblemThresholds,
  scores: Map<ProblemKind, KindScore>,
  misses: string[],
): void {
  const timelines = buildTimelines(window.rows);
  const timelineOf = new Map(timelines.map((timeline) => [timeline.sessionId, timeline]));
  const reports = sessionReports(timelines, window.windowMs, t);
  for (const truth of window.sessions) {
    const reported = reports.get(truth.sessionId) ?? new Map<ProblemKind, Reported>();
    for (const kind of SESSION_KINDS) {
      const score = scores.get(kind)!;
      const expected = truth.expects.includes(kind);
      const found = reported.get(kind);
      if (truth.kind === kind) score.faults += 1;
      if (expected && found) score.truePositives += 1;
      if (expected && !found) {
        score.falseNegatives += 1;
        misses.push(`${window.id}: ${kind} not found in ${truth.sessionId}`);
      }
      if (!expected && found) {
        score.falsePositives += 1;
        misses.push(
          `${window.id}: ${kind} reported in ${truth.lookAlikeOf ? `a look-alike of ${truth.lookAlikeOf}` : truth.kind ? `a session planted with ${truth.kind}` : "a clean session"} (${truth.sessionId})`,
        );
      }
      if (truth.kind !== kind || !found || !truth.step) continue;
      // The step and the cause are scored on the fault itself, not on what it brings with it.
      score.faultsFound += 1;
      if (found.events.has(truth.step)) score.stepExact += 1;
      const at = positions(timelineOf.get(truth.sessionId));
      const planted = at.get(truth.step);
      if (
        planted !== undefined &&
        [...found.events].some((event) => Math.abs((at.get(event) ?? -99) - planted) <= 1)
      )
        score.stepNear += 1;
      else misses.push(`${window.id}: ${kind} found away from its step in ${truth.sessionId}`);
      if (truth.subject.length > 0) {
        score.causeScored += 1;
        if (truth.subject.every((tool) => found.tools.has(tool))) score.causeRight += 1;
        else misses.push(`${window.id}: ${kind} about the wrong tool in ${truth.sessionId}`);
      }
    }
  }
}

/** The typical call of a tool that waits for a person, in the bench: the caller's rule for a wait, with no name in it. */
const BENCH_WAIT_TYPICAL_MS = 30_000;
/** The bench's stand-in for the caller's rule: a tool whose typical finished call takes this long waits. */
export const benchWaits: WaitCheck = (_toolId, durationsMs) => {
  const sorted = [...durationsMs].sort((a, b) => a - b);
  return sorted.length > 0 && sorted[Math.floor(sorted.length / 2)]! >= BENCH_WAIT_TYPICAL_MS;
};

/** How a window is read: its runs when it has them, and waiting and delegating tools left out when it asks. */
export function benchOptions(window: BenchWindow, t: ProblemThresholds): AnalyzeOptions {
  return {
    thresholds: t,
    windowMs: window.windowMs,
    requireEvidence: true,
    ...(window.runs ? { runs: window.runs } : {}),
    ...(window.waits || window.coverage ? { waits: { check: benchWaits } } : {}),
    ...(window.coverage ? { coverage: true } : {}),
  };
}

/** The window issues the page lists for a window. */
function shownWindowIssues(window: BenchWindow, t: ProblemThresholds): Problem[] {
  const analysis = analyzeProblems(window.rows, benchOptions(window, t));
  return analysis.problems.filter((problem) => WINDOW_PROBLEM_KINDS.includes(problem.kind));
}

/** The cause a window issue names, as the planted cause is written. */
function namedCause(problem: Problem): string | null {
  const m = problem.metrics;
  switch (problem.kind) {
    case "recovery_path":
      return problem.toolIds.slice(1).join(">") || null;
    case "segment_outlier":
      return typeof m.segment === "string" ? m.segment : null;
    case "change_point":
      return typeof m.since === "number" ? String(m.since) : null;
    case "answer_truncated":
      return typeof m.outputLimit === "number" ? String(m.outputLimit) : null;
    case "context_growth":
      return typeof m.growthTool === "string" ? m.growthTool : null;
    case "hidden_error":
      return problem.toolIds[0] ?? null;
    case "fixed_call":
      // The cause is said only where the model chooses neither the runs nor the arguments.
      return m.fixedDecision === true ? "fixed_decision" : null;
    case "chained_calls":
      return problem.toolIds[1] ?? null;
    case "costlier_model":
      return typeof m.cheaperModel === "string" ? m.cheaperModel : null;
    case "run_no_answer":
      return typeof m.driverTool === "string"
        ? m.driverTool
        : typeof m.driverKind === "string"
          ? `${m.driverKind}`
          : null;
    default:
      return null;
  }
}

function windowOccurrences(window: BenchWindow, t: ProblemThresholds): ProblemInstance[] {
  const timelines = buildTimelines(window.rows);
  const untimed = window.waits ? new Set(waitingTools(timelines, benchWaits).keys()) : undefined;
  const found = [
    ...detectInWindow(timelines, toolBaselines(timelines), t, untimed).instances,
    ...detectTruncatedAnswers(timelines).instances,
    ...detectContextGrowth(timelines).instances,
    ...detectHiddenErrors(timelines).instances,
    ...detectFixedSteps(timelines, untimed).instances,
  ];
  const covered = window.coverage
    ? [
        ...detectNeverWorks(timelines, toolBaselines(timelines)).instances,
        ...(window.runs ? detectTimeLimitCut(window.runs, timelines).instances : []),
        ...(window.runs ? detectRunEndings(window.runs, timelines).instances : []),
      ]
    : [];
  return window.runs
    ? [
        ...found,
        ...covered,
        ...detectNoAnswerRuns(window.runs, timelines, untimed, window.coverage).instances,
        ...detectModelRoute(window.runs, timelines).instances,
      ]
    : [...found, ...covered];
}

function scoreWindow(
  window: BenchWindow,
  t: ProblemThresholds,
  scores: Map<ProblemKind, KindScore>,
  misses: string[],
): void {
  const shown = shownWindowIssues(window, t);
  const planted = window.planted;
  const matches = (problem: Problem) =>
    planted !== undefined &&
    problem.kind === planted.kind &&
    (planted.subjectTool === null || problem.toolIds[0] === planted.subjectTool);
  for (const problem of shown) {
    if (matches(problem)) continue;
    scores.get(problem.kind)!.falsePositives += 1;
    misses.push(`${window.id}: ${problem.kind} listed about ${problem.subjectKey}, not planted`);
  }
  if (!planted) return;
  const score = scores.get(planted.kind)!;
  score.faults += 1;
  const hit = shown.find(matches);
  if (!hit) {
    score.falseNegatives += 1;
    misses.push(`${window.id}: ${planted.kind} not listed`);
    return;
  }
  score.truePositives += 1;
  score.faultsFound += 1;
  const events = new Set(
    windowOccurrences(window, t)
      .filter((instance) => `${instance.kind}:${instance.subjectKey}` === hit.id)
      .flatMap((instance) => [...(instance.eventIds ?? [instance.eventId])]),
  );
  // A window fault is many steps: found at its step when its occurrences hold nine in ten of them.
  const held = planted.steps.filter((step) => events.has(step)).length;
  if (planted.steps.length > 0 && held >= 0.9 * planted.steps.length) {
    score.stepExact += 1;
    score.stepNear += 1;
  } else {
    misses.push(
      `${window.id}: ${planted.kind} holds ${held} of ${planted.steps.length} planted steps`,
    );
  }
  score.causeScored += 1;
  const named = namedCause(hit);
  const right =
    planted.cause === null
      ? planted.kind === "run_no_answer"
        ? hit.metrics.driverKind === undefined
        : named === null
      : named === planted.cause;
  if (right) score.causeRight += 1;
  else
    misses.push(
      `${window.id}: ${planted.kind} names ${named ?? "no cause"}, planted ${planted.cause ?? "none"}`,
    );
  if (planted.rootCause !== undefined) scoreRoot(window, hit, planted.rootCause, score, misses);
}

/** An issue whose root cause alone is scored; or, in the window of sessions, every error issue, none of which has a planted cause. */
function scoreCauses(
  window: BenchWindow,
  t: ProblemThresholds,
  scores: Map<ProblemKind, KindScore>,
  misses: string[],
): void {
  const problems = analyzeProblems(window.rows, benchOptions(window, t)).problems;
  const planted = window.planted;
  if (planted) {
    const problem = problems.find(
      (one) =>
        one.kind === planted.kind &&
        (planted.subjectTool === null || one.toolIds[0] === planted.subjectTool),
    );
    scoreRoot(window, problem, planted.rootCause ?? null, scores.get(planted.kind)!, misses);
    return;
  }
  // The faults of the window of sessions are spread at random: no cause should be named.
  for (const problem of problems)
    if (problem.kind === "error_group" || problem.kind === "ended_on_failure")
      scoreRoot(window, problem, null, scores.get(problem.kind)!, misses);
}

/** The score of every kind over the given windows, and over the held-out domain alone. */
export function scoreBench(
  windows: readonly BenchWindow[],
  t: ProblemThresholds = resolveProblemThresholds({}),
): BenchScore {
  const run = (list: readonly BenchWindow[]) => {
    const scores = new Map<ProblemKind, KindScore>(
      [...SESSION_KINDS, ...WINDOW_PROBLEM_KINDS].map((kind) => [kind, blank(kind)]),
    );
    const misses: string[] = [];
    for (const window of list) {
      if (window.role === "sessions") {
        scoreSessions(window, t, scores, misses);
        scoreCauses(window, t, scores, misses);
      }
      if (window.role === "cause") scoreCauses(window, t, scores, misses);
      else scoreWindow(window, t, scores, misses);
    }
    return { scores: [...scores.values()], misses };
  };
  const all = run(windows);
  const heldOut = run(windows.filter((window) => window.heldOut));
  return { all: all.scores, heldOut: heldOut.scores, misses: all.misses };
}

const pct = (value: number | null) =>
  value === null ? "  -  " : `${(value * 100).toFixed(0).padStart(4)}%`;

/** The score as a table, one row a kind. */
export function scoreTable(score: BenchScore): string {
  const held = new Map(score.heldOut.map((row) => [row.kind, row]));
  const header =
    "kind                 faults  prec   recall step   ±1     cause  root   | held-out: prec   recall cause  root";
  const lines = score.all.map((row) => {
    const h = held.get(row.kind)!;
    return [
      row.kind.padEnd(20),
      String(row.faults).padStart(6),
      pct(precisionOf(row)),
      pct(recallOf(row)),
      pct(stepOf(row)),
      pct(nearOf(row)),
      pct(causeOf(row)),
      pct(rootOf(row)),
      " |          ",
      pct(precisionOf(h)),
      pct(recallOf(h)),
      pct(causeOf(h)),
      pct(rootOf(h)),
    ].join("  ");
  });
  return [header, ...lines].join("\n");
}
