import { failureRate, rejectedWithinMs, type ToolBaselines, toolBaselines } from "./baselines";
import { telemetryCapabilities, telemetryGaps } from "./capabilities";
import { causeReading, searchCause } from "./causes";
import { detectRunEndings } from "./detect-ending";
import { detectContextGrowth, detectTruncatedAnswers } from "./detect-model";
import { detectHiddenErrors } from "./detect-result";
import { detectNoAnswerRuns, detectTimeLimitCut } from "./detect-run";
import { detectInSession, toolMedians } from "./detect-session";
import { detectInWindow } from "./detect-window";
import { errorGroupId, groupErrors } from "./errors";
import {
  issueEvidence,
  issueTier,
  issueVerdict,
  LOOK_AT_PATTERN_REASONS,
  type LookAtPatternReason,
  lookAtEvidence,
  type WithheldCount,
  type WithheldReason,
} from "./evidence";
import { fingerprintError } from "./fingerprint";
import { detectFixedSteps } from "./fixed-steps";
import { problemGroup } from "./groups";
import { isImportant, issueReach, type MinorCount } from "./importance";
import { detectModelRoute } from "./model-route";
import { detectNeverWorks, FOLDED_INTO_NEVER_WORKS } from "./never-works";
import { detectCostlyRepeats, withRepeatFacts } from "./repeats";
import { DEFAULT_PROBLEM_THRESHOLDS, type ProblemThresholds } from "./thresholds";
import {
  BYTES_PER_TOKEN,
  buildTimelines,
  sumUsd,
  timelineSpanMs,
  tokensMeasuredIn,
} from "./timeline";
import {
  type ErrorClass,
  type ErrorGroup,
  MAX_EXAMPLES,
  PROBLEM_KINDS,
  type Problem,
  type ProblemAnalysis,
  type ProblemEventRow,
  type ProblemExample,
  type ProblemInstance,
  type ProblemKind,
  type ProblemMetric,
  type ProblemSeverity,
  type RunSummary,
  type SessionProblems,
  type SessionTimeline,
} from "./types";
import { type WaitCheck, waitingTools } from "./waits";
import { wasteOf } from "./waste";

/**
 * The whole reading: rows to sessions, every detector over them, and the
 * occurrences added up into problems, error groups and a line per session.
 * Pure and deterministic, so a test, the seed and the page run the same code.
 */

const MINUTE_MS = 60_000;
/** Errors the agent did not cause: the tool's service failed, was slow or throttled. */
const OUTSIDE: ReadonlySet<ErrorClass> = new Set<ErrorClass>(["server", "timeout", "rate_limit"]);

/** Where severity changes. Counts are of the window read, not rates. */
const SEVERITY = {
  errorManyCalls: 20,
  errorSomeCalls: 5,
  burstManySessions: 3,
  repeatManyCalls: 50,
  circleManyOccurrences: 3,
  slowHighMs: 10 * MINUTE_MS,
  slowMediumMs: MINUTE_MS,
  argsHighBytes: 10_000_000,
  searchManyOccurrences: 5,
  guessManyCalls: 20,
  endedManySessions: 10,
  /** A failure rate this much over its control (another harness, or before a day). */
  segmentHighGap: 0.15,
  changeHighRatio: 3,
} as const;

const num = (value: ProblemMetric | undefined): number => (typeof value === "number" ? value : 0);

/** Every occurrence the session detectors find, before it is added up. Error groups are read apart (`groupErrors`). */
export function detectInstances(
  timelines: readonly SessionTimeline[],
  t: ProblemThresholds = DEFAULT_PROBLEM_THRESHOLDS,
): ProblemInstance[] {
  const medians = toolMedians(timelines, t);
  // A session still going at the end of the window has not ended on anything yet.
  const newest = timelines.reduce(
    (latest, timeline) => Math.max(latest, timeline.calls[timeline.calls.length - 1]?.at ?? 0),
    0,
  );
  return timelines.flatMap((timeline) =>
    detectInSession(timeline, medians, t, newest - t.sessionOverMs),
  );
}

function mergeMetrics(instances: readonly ProblemInstance[]): Record<string, ProblemMetric> {
  const out: Record<string, ProblemMetric> = {};
  for (const instance of instances) {
    for (const [name, value] of Object.entries(instance.metrics)) {
      const current = out[name];
      if (current === undefined || current === null) out[name] = value;
      else if (typeof current === "number" && typeof value === "number")
        out[name] = name.startsWith("max") ? Math.max(current, value) : current + value;
    }
  }
  return out;
}

function examplesOf(instances: readonly ProblemInstance[]): ProblemExample[] {
  const out: ProblemExample[] = [];
  const shown = new Set<string>();
  for (const instance of [...instances].sort(
    (a, b) => b.endAt - a.endAt || (a.eventId < b.eventId ? -1 : 1),
  )) {
    if (out.length >= MAX_EXAMPLES) break;
    if (shown.has(instance.sessionId)) continue;
    shown.add(instance.sessionId);
    out.push({
      sessionId: instance.sessionId,
      eventId: instance.eventId,
      at: instance.endAt,
      calls: instance.calls,
    });
  }
  return out;
}

/** How much a problem matters, from what it cost and whether the agent got past it. */
export function severityOf(
  problem: Pick<
    Problem,
    "kind" | "occurrences" | "calls" | "sessions" | "toolMs" | "argsBytes" | "metrics" | "error"
  >,
): ProblemSeverity {
  const m = problem.metrics;
  const outside = problem.error !== undefined && OUTSIDE.has(problem.error.errorClass);
  switch (problem.kind) {
    case "error_burst":
      return outside || problem.sessions >= SEVERITY.burstManySessions ? "high" : "medium";
    case "error_group": {
      const stuck = problem.calls - num(m.recovered);
      if (
        (outside && problem.sessions >= 2) ||
        problem.calls >= SEVERITY.errorManyCalls ||
        (problem.calls >= SEVERITY.errorSomeCalls && stuck * 2 >= problem.calls)
      )
        return "high";
      return problem.calls >= SEVERITY.errorSomeCalls ? "medium" : "low";
    }
    case "retry_while_failing":
      return num(m.recovered) < problem.occurrences ? "high" : "medium";
    case "repeated_call":
      return num(m.duplicates) > 0 || problem.calls >= SEVERITY.repeatManyCalls ? "medium" : "low";
    case "call_circle":
      return num(m.errors) > 0 || problem.occurrences >= SEVERITY.circleManyOccurrences
        ? "medium"
        : "low";
    case "slow_call":
      return problem.toolMs >= SEVERITY.slowHighMs
        ? "high"
        : problem.toolMs >= SEVERITY.slowMediumMs
          ? "medium"
          : "low";
    case "large_arguments":
      return problem.argsBytes >= SEVERITY.argsHighBytes
        ? "high"
        : num(m.resent) > 0
          ? "medium"
          : "low";
    case "search_run":
      return num(m.endedWithoutCall) > 0 || problem.occurrences >= SEVERITY.searchManyOccurrences
        ? "medium"
        : "low";
    case "guessed_tool":
      return num(m.failed) > 0 || problem.calls >= SEVERITY.guessManyCalls ? "medium" : "low";
    case "ended_on_failure":
      // The agent gave up: as bad as an error it never got past.
      return problem.sessions >= SEVERITY.endedManySessions ? "high" : "medium";
    case "recovery_path":
      return problem.sessions >= SEVERITY.endedManySessions ? "high" : "medium";
    case "segment_outlier":
      return num(m.rate) - num(m.otherRate) >= SEVERITY.segmentHighGap ? "high" : "medium";
    case "run_no_answer":
      return num(m.noAnswerRate) >= 0.01 || problem.occurrences >= 100 ? "high" : "medium";
    case "answer_truncated":
      return num(m.truncatedRate) >= 0.01 || num(m.truncatedCalls) >= 100 ? "high" : "medium";
    case "context_growth":
      return num(m.growingRate) >= 0.1 ? "high" : "medium";
    case "hidden_error":
      return num(m.hiddenRate) >= 0.05 ? "high" : "medium";
    case "fixed_call":
      // A quarter of the runs or more pay a model call to make one call.
      return num(m.fixedRunShare) >= 0.25 ? "high" : "medium";
    case "chained_calls":
      return problem.occurrences >= 500 ? "high" : "medium";
    case "never_works":
      // Every call of the tool failed: nothing it was called for got done.
      return "high";
    case "time_limit_cut":
      return num(m.cutRate) >= 0.01 || problem.occurrences >= 100 ? "high" : "medium";
    case "tool_pending":
    case "empty_answer":
      return num(m.endedRate) >= 0.01 || problem.occurrences >= 100 ? "high" : "medium";
    case "costlier_model":
      // Half the cost or less on the cheaper model, over a hundred runs or more.
      return num(m.savingShare) >= 0.5 && problem.occurrences >= 100 ? "high" : "medium";
    case "change_point":
      return m.measure === "latency"
        ? num(m.after) >= SEVERITY.changeHighRatio * num(m.before)
          ? "high"
          : "medium"
        : num(m.after) - num(m.before) >= SEVERITY.segmentHighGap
          ? "high"
          : "medium";
  }
}

/** Occurrences of one kind and subject, added up into one problem. */
export function aggregateInstances(instances: readonly ProblemInstance[]): Problem[] {
  const groups = new Map<string, ProblemInstance[]>();
  for (const instance of instances) {
    const id = `${instance.kind}:${instance.subjectKey}`;
    const list = groups.get(id);
    if (list) list.push(instance);
    else groups.set(id, [instance]);
  }
  return [...groups].map(([id, list]) => {
    const first = list[0]!;
    const draft = {
      id,
      kind: first.kind,
      subjectKey: first.subjectKey,
      toolIds: first.toolIds,
      occurrences: list.length,
      calls: list.reduce((total, instance) => total + instance.calls, 0),
      sessions: new Set(list.map((instance) => instance.sessionId)).size,
      toolMs: list.reduce((total, instance) => total + instance.toolMs, 0),
      argsBytes: list.reduce((total, instance) => total + instance.argsBytes, 0),
      costUsd: sumUsd(list.map((instance) => instance.costUsd)),
      tokens: list.reduce((total, instance) => total + instance.tokens, 0),
      firstSeenAt: Math.min(...list.map((instance) => instance.startAt)),
      lastSeenAt: Math.max(...list.map((instance) => instance.endAt)),
      metrics: mergeMetrics(list),
      examples: examplesOf(list),
      ...(first.error ? { error: first.error } : {}),
    };
    return { ...draft, severity: severityOf(draft) };
  });
}

/** Error groups as problems: one per group, and one more for a group that came in bursts. */
export function errorProblems(groups: readonly ErrorGroup[]): Problem[] {
  return groups.flatMap((group) => {
    const base = {
      subjectKey: group.id,
      toolIds: [group.toolId],
      argsBytes: 0,
      error: group.error,
    };
    const grouped = {
      ...base,
      ...(group.hint ? { hint: group.hint } : {}),
      id: `error_group:${group.id}`,
      kind: "error_group" as const,
      occurrences: group.count,
      calls: group.count,
      sessions: group.sessions,
      toolMs: group.toolMs,
      costUsd: group.costUsd,
      tokens: group.tokens,
      firstSeenAt: group.firstSeenAt,
      lastSeenAt: group.lastSeenAt,
      metrics: {
        recovered: group.recovered,
        endedSession: group.endedSession,
        failedAgain: group.failedAgain,
        movedOn: group.movedOn,
        fastRejected: group.fastRejected,
        ...(group.failedArgsBytes === null ? {} : { failedArgsBytes: group.failedArgsBytes }),
        ...(group.workedArgsBytes === null ? {} : { workedArgsBytes: group.workedArgsBytes }),
        bursts: group.incidents.length,
      },
      examples: group.examples,
    };
    const out: Problem[] = [{ ...grouped, severity: severityOf(grouped) }];
    const { incidents } = group;
    if (incidents.length > 0) {
      // Sessions hit at once, in the widest burst.
      const widest = Math.max(...incidents.map((incident) => incident.sessions));
      const burst = {
        ...base,
        id: `error_burst:${group.id}`,
        kind: "error_burst" as const,
        occurrences: incidents.length,
        calls: incidents.reduce((total, incident) => total + incident.errors, 0),
        sessions: new Set(incidents.flatMap((incident) => incident.sessionIds)).size,
        toolMs: incidents.reduce((total, incident) => total + incident.toolMs, 0),
        costUsd: sumUsd(incidents.map((incident) => incident.costUsd)),
        tokens: incidents.reduce((total, incident) => total + incident.tokens, 0),
        firstSeenAt: Math.min(...incidents.map((incident) => incident.startAt)),
        lastSeenAt: Math.max(...incidents.map((incident) => incident.endAt)),
        metrics: { maxSessions: widest },
        // Incidents are newest first: the newest burst's sessions.
        examples: incidents[0]!.examples,
        incidents,
      };
      out.push({ ...burst, severity: severityOf({ ...burst, sessions: widest }) });
    }
    return out;
  });
}

const SEVERITY_RANK: Readonly<Record<ProblemSeverity, number>> = { high: 0, medium: 1, low: 2 };

/** Worst first: severity, then sessions hit, then calls. */
export function compareProblems(a: Problem, b: Problem): number {
  return (
    SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
    b.sessions - a.sessions ||
    b.calls - a.calls ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

/** A line per session that called or searched, oldest first. */
export function sessionLines(
  timelines: readonly SessionTimeline[],
  instances: readonly ProblemInstance[],
  groups: readonly ErrorGroup[],
): SessionProblems[] {
  const found = new Map<string, { problems: number; kinds: Set<ProblemKind> }>();
  const note = (sessionId: string, kind: ProblemKind) => {
    const entry = found.get(sessionId) ?? { problems: 0, kinds: new Set<ProblemKind>() };
    entry.problems += 1;
    entry.kinds.add(kind);
    found.set(sessionId, entry);
  };
  for (const instance of instances) note(instance.sessionId, instance.kind);
  for (const group of groups) {
    // An error counts once per session and cause, however many times it failed there.
    for (const sessionId of group.sessionIds) note(sessionId, "error_group");
    for (const incident of group.incidents)
      for (const sessionId of incident.sessionIds) note(sessionId, "error_burst");
  }
  return timelines
    .filter((timeline) => timeline.steps.length > 0)
    .map((timeline) => {
      const entry = found.get(timeline.sessionId);
      const times = [
        ...timeline.steps.map((step) => (step.kind === "call" ? step.call.at : step.search.at)),
        ...timeline.modelCalls.map((call) => call.at),
      ];
      return {
        sessionId: timeline.sessionId,
        startedAt: Math.min(...times),
        endedAt: Math.max(...times),
        calls: timeline.calls.length,
        errors: timeline.calls.filter((call) => call.outcome === "error").length,
        unfinishedCalls: timeline.calls.filter((call) => call.outcome === "unfinished").length,
        toolMs: timeline.calls.reduce((total, call) => total + (call.tookMs ?? 0), 0),
        argsBytes: timeline.calls.reduce((total, call) => total + (call.argsBytes ?? 0), 0),
        modelCalls: timeline.modelCalls.length,
        tokens: tokensMeasuredIn(timeline)
          ? timeline.modelCalls.reduce((total, call) => total + call.tokens, 0)
          : Math.round(
              timeline.calls.reduce((total, call) => total + (call.argsBytes ?? 0), 0) /
                BYTES_PER_TOKEN,
            ),
        costUsd: sumUsd(timeline.modelCalls.map((call) => call.costUsd)),
        problems: entry?.problems ?? 0,
        kinds: entry ? PROBLEM_KINDS.filter((kind) => entry.kinds.has(kind)) : [],
      };
    });
}

export interface AnalyzeOptions {
  thresholds?: ProblemThresholds;
  /** The window the rows were read over, in ms; from the first to the last row when left out. */
  windowMs?: number;
  /**
   * Show only issues whose cause the traces hold (`evidence.ts`); the rest are
   * counted as withheld, with why. Off, every issue over the session threshold is listed, as before.
   */
  requireEvidence?: boolean;
  /**
   * The tools of the project's catalog, so an issue whose change is to a tool
   * the project does not own is withheld. Null when the project sent none (then
   * ownership is unknown, and said as a gap); left out, it is not asked.
   */
  ownedTools?: ReadonlySet<string> | null;
  /**
   * The window's runs from their summaries, for the run-level detector
   * (`detect-run.ts`): read with the evidence check only. Left out, runs are
   * not read.
   */
  runs?: readonly RunSummary[];
  /**
   * Leave tools that wait or delegate out of the rules that judge a tool's
   * speed (`waits.ts`). A tool that delegates is read from the runs; `check`
   * is the caller's rule for one that waits. Left out, every tool is judged,
   * as before.
   */
  waits?: { check?: WaitCheck };
  /**
   * Show more, each at the tier its traces hold (`sessionIssues`): a
   * tool that never works, runs cut at a time limit, failures with no reason a
   * rule can read at the Hypothesis tier ("to look at", no cause and no fix),
   * and no tool that waits or delegates counted as repeated or slow. Needs the
   * evidence check. Left out, the reading is as before.
   */
  coverage?: boolean;
  /** Return where every listed issue and failed call happened (`whereabouts`), from this same reading. */
  whereabouts?: boolean;
}

/** Withheld reasons an error is still worth a look for: it failed, but nothing names why. */
const LOOK_AT_REASONS: ReadonlySet<WithheldReason> = new Set(["no_error_text", "unknown_cause"]);
/** The error kinds listed to look at when their reason is not known. */
const LOOK_AT_KINDS: ReadonlySet<ProblemKind> = new Set([
  "error_group",
  "ended_on_failure",
  "retry_while_failing",
]);
/** A pattern held back for want of a cause is listed to look at when it stands out and is big enough. */
const LOOK_AT_PATTERN: ReadonlySet<WithheldReason> = new Set(LOOK_AT_PATTERN_REASONS);
/** Look-at kinds whose calls are not counted as waste: nothing says the calls were not needed. */
const LOOK_AT_CLAIMS_WASTE: ReadonlySet<ProblemKind> = new Set([...LOOK_AT_KINDS, "error_burst"]);
/** A failure the agent got past is how it works (a command corrected, a file not found): listed when it did not get past at least this share, or when it fails far more often than the project's other tools. */
export const LOOK_AT_STUCK_SHARE = 0.5;
/** A failure the agent gets past still stands out when it is at least this many times the project's other tools' failure rate (and 5% of its tool's calls). */
export const LOOK_AT_RATE_RATIO = 2;
/** A loop is the agent going round a failure, not a pipeline, when at least this share of its calls failed. */
export const LOOK_AT_LOOP_FAILED_SHARE = 0.1;

/**
 * Whether a pattern with no cause stands out from the agent's own way of
 * working. Calling a tool many times, a tool that is always slow, a large
 * input sent once, searches in a row and a detour that follows successes as
 * often as failures are how agents work: never listed. A burst of failures in
 * several sessions at once is denser than its error's own rate, and a loop
 * whose rounds fail is the agent going round a failure: those stand out.
 */
function standsOut(problem: Problem): boolean {
  switch (problem.kind) {
    case "error_burst":
      return true;
    case "call_circle":
      return (
        problem.calls > 0 &&
        num(problem.metrics.errors) / problem.calls >= LOOK_AT_LOOP_FAILED_SHARE
      );
    default:
      return false;
  }
}

/**
 * Whether a pattern with no cause is big enough for a row: seen in a tenth of
 * the sessions that use its tool (for searches, of all sessions) and at least
 * ten times, the floors an error with a cause is held to.
 */
function lookAtPatternWorthRow(
  problem: Problem,
  t: ProblemThresholds,
  totalSessions: number,
): boolean {
  const reach =
    problem.toolIds.length > 0 || totalSessions === 0
      ? issueReach(problem)
      : problem.sessions / totalSessions;
  return reach >= t.importantReach && problem.occurrences >= t.importantMinCalls;
}

/**
 * The share of an error's failures the agent did not get past (the same tool
 * did not work within the next few calls). An error group only: a session that
 * stopped on a failure, or a retry that failed again, did not get past it.
 */
function stuckShare(problem: Problem): number {
  if (problem.kind !== "error_group") return 1;
  return problem.calls > 0 ? 1 - num(problem.metrics.recovered) / problem.calls : 0;
}

/** An error to look at is worth a row also when it is this share of its tool's finished calls. */
export const LOOK_AT_TOOL_SHARE = 0.05;
/** What an error to look at says in place of its cause. */
export const LOOK_AT_CAUSE = "Not known: the failures carry no reason a rule can read.";
/** Failures turned down at once, at least this share of them, point at the input. */
const LOOK_AT_REJECTED_SHARE = 0.3;

/** What an error to look at says in place of its cause, with the facts that point somewhere. */
function lookAtCause(problem: Problem): string {
  const pointers: string[] = [];
  const rejected = problem.metrics.rejectedAtOnceShare;
  if (typeof rejected === "number" && rejected >= LOOK_AT_REJECTED_SHARE)
    pointers.push(
      `${Math.round(rejected * 100)}% of them came back at once, far faster than its calls that work: the tool turned the input down before any work`,
    );
  if (/\b404\b/.test(problem.error?.template ?? ""))
    pointers.push("they return 404: what the call asked for does not exist");
  return pointers.length > 0
    ? `${LOOK_AT_CAUSE} What points somewhere: ${pointers.join("; ")}.`
    : LOOK_AT_CAUSE;
}

/**
 * Each single-tool issue with its tool's own figures, for its control and its
 * target: the tool's finished and failed calls, the sessions it failed in,
 * and the failure rate of the project's other tools.
 */
function withToolFigures(
  problem: Problem,
  baselines: ToolBaselines,
  rejected: ReadonlyMap<string, { timed: number; rejected: number }>,
  coveredDays: number,
): Problem {
  const toolId = problem.toolIds[0];
  const stats = toolId ? baselines.byTool.get(toolId) : undefined;
  if (!stats) return { ...problem, metrics: { coveredDays, ...problem.metrics } };
  // An error's failures turned down far faster than the tool's calls that work: on their arguments.
  const errorRejects =
    problem.kind === "error_group" ? rejected.get(problem.subjectKey) : undefined;
  const others = {
    finished: baselines.project.finished - stats.finished,
    failures: baselines.project.failures - stats.failures,
  };
  return {
    ...problem,
    metrics: {
      toolCalls: stats.finished,
      toolFailures: stats.failures,
      toolFailedSessions: stats.failedSessions,
      // The sessions the issue could have been seen in: the tool's, or for a harness issue that harness's.
      scopeSessions:
        (typeof problem.metrics.segment === "string"
          ? baselines.bySegment.get(`${toolId}|${problem.metrics.segment}`)?.sessions
          : undefined) ?? stats.sessions,
      otherToolsRate: Math.round(failureRate(others) * 10_000) / 10_000,
      coveredDays,
      ...(errorRejects && errorRejects.timed > 0
        ? {
            rejectedAtOnceShare:
              Math.round((errorRejects.rejected / errorRejects.timed) * 10_000) / 10_000,
          }
        : {}),
      ...problem.metrics,
    },
  };
}

/**
 * With coverage: each repeated call with what its repeats were (after an
 * answer, from another run), and the short runs of a costly call sent again
 * after it answered (`repeats.ts`).
 */
function withCostlyRepeats(
  found: readonly ProblemInstance[],
  timelines: readonly SessionTimeline[],
  t: ProblemThresholds,
): ProblemInstance[] {
  const byId = new Map(timelines.map((timeline) => [timeline.sessionId, timeline]));
  const taken = new Set(
    found
      .filter((instance) => instance.kind === "repeated_call")
      .flatMap((instance) => [...(instance.eventIds ?? [instance.eventId])]),
  );
  return [
    ...found.map((instance) => {
      const timeline = byId.get(instance.sessionId);
      return timeline ? withRepeatFacts(instance, timeline) : instance;
    }),
    ...timelines.flatMap((timeline) => detectCostlyRepeats(timeline, t, taken)),
  ];
}

/** The runs a run-level detector named. */
const tracesOf = (findings: { instances: readonly ProblemInstance[] } | null): Set<string> =>
  new Set((findings?.instances ?? []).flatMap((one) => (one.traceId ? [one.traceId] : [])));

/** The reading of a window of rows. */
export function analyzeProblems(
  rows: readonly ProblemEventRow[],
  options: AnalyzeOptions = {},
): ProblemAnalysis {
  const t = options.thresholds ?? DEFAULT_PROBLEM_THRESHOLDS;
  const timelines = buildTimelines(rows);
  const errors = groupErrors(timelines, options.windowMs ?? timelineSpanMs(timelines), t);
  const baselines = toolBaselines(timelines);
  // The window detectors report against a control, so they run with the evidence check; without it the reading is as before.
  const untimed = options.waits ? waitingTools(timelines, options.waits.check) : null;
  const coverage = options.requireEvidence === true && options.coverage === true;
  const inWindow = options.requireEvidence
    ? detectInWindow(
        timelines,
        baselines,
        t,
        untimed ? new Set(untimed.keys()) : undefined,
        coverage,
      )
    : { instances: [], facts: new Map<string, Record<string, ProblemMetric>>() };
  const noAnswer =
    options.requireEvidence && options.runs
      ? detectNoAnswerRuns(
          options.runs,
          timelines,
          untimed ? new Set(untimed.keys()) : undefined,
          coverage,
        )
      : null;
  const timeLimit = coverage && options.runs ? detectTimeLimitCut(options.runs, timelines) : null;
  // How a run ended is told once: a time limit first, then a tool that never started or an empty answer.
  const endings =
    coverage && options.runs
      ? detectRunEndings(options.runs, timelines, tracesOf(timeLimit))
      : null;
  const endingTold = new Set([...tracesOf(endings), ...(coverage ? tracesOf(noAnswer) : [])]);
  // The model-call issues, read with the evidence check only, as the other window issues are.
  const fromModels = options.requireEvidence
    ? [
        detectTruncatedAnswers(timelines, endingTold),
        detectContextGrowth(timelines),
        detectHiddenErrors(timelines),
        detectFixedSteps(timelines, untimed ? new Set(untimed.keys()) : undefined, coverage),
      ]
    : [];
  // A task that runs on two models: read from the runs whose task is known.
  const routes =
    options.requireEvidence && options.runs ? detectModelRoute(options.runs, timelines) : null;
  // Shown more widely: a tool that never works, runs cut at a time limit.
  const fromCoverage = coverage
    ? [
        detectNeverWorks(timelines, baselines),
        ...(timeLimit ? [timeLimit] : []),
        ...(endings ? [endings] : []),
      ]
    : [];
  const parts = [
    inWindow,
    ...(noAnswer ? [noAnswer] : []),
    ...fromModels,
    ...(routes ? [routes] : []),
    ...fromCoverage,
  ];
  const releases = new Map((options.runs ?? []).map((run) => [run.traceId, run.release ?? null]));
  const windowFindings =
    parts.length === 1
      ? inWindow
      : {
          instances: parts.flatMap((part) => part.instances),
          facts: new Map(parts.flatMap((part) => [...part.facts])),
          causes: new Map(parts.flatMap((part) => [...(part.causes ?? [])])),
          causeFacts: new Map(parts.flatMap((part) => [...(part.causeFacts ?? [])])),
        };
  // A tool that waits or delegates is slow and called again by its nature: with coverage, not counted for it.
  const timedOnly = (instance: ProblemInstance): boolean =>
    !(
      coverage &&
      untimed &&
      (instance.kind === "repeated_call" || instance.kind === "slow_call") &&
      untimed.has(instance.toolIds[0] ?? "")
    );
  const fromSessions = detectInstances(timelines, t).filter(timedOnly);
  const instances = [
    ...(coverage ? withCostlyRepeats(fromSessions, timelines, t).filter(timedOnly) : fromSessions),
    ...windowFindings.instances,
  ];
  // Only issues seen in enough sessions are shown: a one-off is not something to fix. Everything that
  // follows (the error list, each session's issues, the Pareto's causes) reads the shown ones only.
  // Retries of an error are told with what that error's message says to change.
  const hintOf = new Map(
    errors.flatMap((group) => (group.hint ? [[group.id, group.hint] as const] : [])),
  );
  const retries = aggregateInstances(instances).map((problem) => {
    const hint =
      problem.kind === "retry_while_failing" ? hintOf.get(problem.subjectKey) : undefined;
    // A window detector's facts are the whole window's, set once the occurrences are added up.
    const facts = windowFindings.facts.get(problem.id);
    const withFacts = facts ? { ...problem, metrics: { ...problem.metrics, ...facts } } : problem;
    const ranked = facts ? { ...withFacts, severity: severityOf(withFacts) } : withFacts;
    return hint ? { ...ranked, hint } : ranked;
  });
  const telemetry = {
    ...telemetryCapabilities(timelines),
    ...(options.ownedTools === undefined
      ? {}
      : { catalogKnown: options.ownedTools !== null && options.ownedTools.size > 0 }),
  };
  const withheldBy = new Map<WithheldReason, { issues: number; sessions: number }>();
  const minorBy = new Map<ProblemKind, { issues: number; sessions: number }>();
  const unlisted: Problem[] = [];
  // The days the rows cover, first event to last: what "over the window" and "per month" are counted on.
  const coveredDays = Math.max(1, Math.ceil(timelineSpanMs(timelines) / 86_400_000));
  const rejected = new Map<string, { timed: number; rejected: number }>();
  if (options.requireEvidence) {
    for (const timeline of timelines) {
      for (const call of timeline.calls) {
        if (call.outcome !== "error" || call.tookMs === null) continue;
        const bound = rejectedWithinMs(baselines.byTool.get(call.toolId), t.fastRejectMs);
        if (bound === null) continue;
        const id = errorGroupId(call.toolId, fingerprintError(call.error));
        const entry = rejected.get(id) ?? { timed: 0, rejected: 0 };
        rejected.set(id, entry);
        entry.timed += 1;
        if (call.tookMs <= bound) entry.rejected += 1;
      }
    }
  }
  const judged = [...retries, ...errorProblems(errors)]
    .filter((problem) => problem.sessions >= t.minIssueSessions)
    .flatMap((problem) => {
      if (!options.requireEvidence) return [problem];
      // The tool's own figures are the control and the target of what is shown.
      const figured = withToolFigures(problem, baselines, rejected, coveredDays);
      const verdict = issueVerdict(figured, telemetry, {
        owned: options.ownedTools ?? null,
        thresholds: t,
      });
      // An error with no reason a rule can read: with coverage, listed to look at, with no cause and no fix.
      const lookAt =
        coverage &&
        !verdict.shown &&
        LOOK_AT_KINDS.has(figured.kind) &&
        LOOK_AT_REASONS.has(verdict.reason)
          ? issueEvidence(figured, { owned: options.ownedTools ?? null })
          : null;
      // A pattern with no cause in the traces: with coverage, listed to look at when big enough.
      if (
        coverage &&
        !verdict.shown &&
        !LOOK_AT_KINDS.has(figured.kind) &&
        LOOK_AT_PATTERN.has(verdict.reason) &&
        standsOut(figured) &&
        lookAtPatternWorthRow(figured, t, timelines.length)
      ) {
        const evidence = lookAtEvidence(figured, verdict.reason as LookAtPatternReason, {
          owned: options.ownedTools ?? null,
        });
        if (evidence.change.owned !== false)
          return [
            {
              ...figured,
              metrics: { ...figured.metrics, lookAt: true, lookAtReason: verdict.reason },
              evidence,
            },
          ];
      }
      if (lookAt && lookAt.change.owned !== false) {
        const toolShare =
          num(figured.metrics.toolCalls) > 0 ? figured.calls / num(figured.metrics.toolCalls) : 0;
        // It stands out when the agent did not get past it, or when it fails the tool far more often than the project's other tools fail.
        const failsMore =
          toolShare >= LOOK_AT_TOOL_SHARE &&
          toolShare >= LOOK_AT_RATE_RATIO * num(figured.metrics.otherToolsRate);
        if (
          (isImportant(figured, t) || toolShare >= LOOK_AT_TOOL_SHARE) &&
          (stuckShare(figured) >= LOOK_AT_STUCK_SHARE || failsMore)
        )
          return [
            {
              ...figured,
              metrics: { ...figured.metrics, lookAt: true },
              evidence: { ...lookAt, cause: lookAtCause(figured) },
            },
          ];
        if (figured.kind === "error_group")
          unlisted.push({
            ...figured,
            metrics: { ...figured.metrics, lookAt: true },
            evidence: { ...lookAt, cause: lookAtCause(figured) },
            tier: "hypothesis",
          });
      }
      if (verdict.shown) {
        if (isImportant(figured, t)) return [{ ...figured, evidence: verdict.evidence }];
        // Real, with its cause in the traces, but too small for a row: counted, not listed.
        if (figured.kind === "error_group")
          unlisted.push({
            ...figured,
            evidence: verdict.evidence,
            tier: issueTier(figured),
          });
        const small = minorBy.get(figured.kind) ?? { issues: 0, sessions: 0 };
        minorBy.set(figured.kind, {
          issues: small.issues + 1,
          sessions: small.sessions + figured.sessions,
        });
        return [];
      }
      const count = withheldBy.get(verdict.reason) ?? { issues: 0, sessions: 0 };
      withheldBy.set(verdict.reason, {
        issues: count.issues + 1,
        sessions: count.sessions + problem.sessions,
      });
      return [];
    })
    .sort(compareProblems);
  const withheld: WithheldCount[] = [...withheldBy]
    .map(([reason, count]) => ({ reason, ...count }))
    .sort((a, b) => b.issues - a.issues);
  // An error and its bursts are one thing to look at: where both are shown, the bursts are told with the error.
  const shownErrorIds = new Set(
    judged.filter((problem) => problem.kind === "error_group").map((problem) => problem.subjectKey),
  );
  const burstOf = new Map(
    judged
      .filter((problem) => problem.kind === "error_burst")
      .map((problem) => [problem.subjectKey, problem]),
  );
  // A tool that never works is one thing to look at: its errors, the runs that stopped on it and its retries are told with it.
  const neverWorks = new Set(
    judged.filter((problem) => problem.kind === "never_works").map((problem) => problem.subjectKey),
  );
  const problems = !options.requireEvidence
    ? judged
    : judged
        .filter(
          (problem) => !(problem.kind === "error_burst" && shownErrorIds.has(problem.subjectKey)),
        )
        .filter(
          (problem) =>
            !(
              FOLDED_INTO_NEVER_WORKS.has(problem.kind) && neverWorks.has(problem.toolIds[0] ?? "")
            ),
        )
        .map((problem) => {
          const burst =
            problem.kind === "error_group" ? burstOf.get(problem.subjectKey) : undefined;
          const told = burst?.incidents ? { ...problem, incidents: burst.incidents } : problem;
          // The cause, beside the issue: its metrics, words and evidence are as before.
          // An error to look at has no cause to search: nothing in its failures says why.
          const search =
            problem.metrics.lookAt === true
              ? null
              : (windowFindings.causes?.get(problem.id) ??
                searchCause(problem, timelines, releases));
          const causeFacts = windowFindings.causeFacts?.get(problem.id);
          const withCause = search
            ? {
                ...told,
                cause: { ...causeReading(search), ...(causeFacts ? { facts: causeFacts } : {}) },
              }
            : told;
          return {
            ...withCause,
            tier:
              withCause.metrics.lookAt === true ? ("hypothesis" as const) : issueTier(withCause),
          };
        });
  const minor: MinorCount[] = PROBLEM_KINDS.flatMap((kind) =>
    minorBy.has(kind) ? [{ kind, ...minorBy.get(kind)! }] : [],
  );
  const shown = new Set(problems.map((problem) => problem.id));
  const shownInstances = instances.filter((instance) =>
    shown.has(`${instance.kind}:${instance.subjectKey}`),
  );
  const shownErrors = errors.filter((group) => shown.has(`error_group:${group.id}`));
  // Waste is counted over every issue, so a call a hidden issue claims is not handed to another. The
  // causes are the shown issues only, their shares parts of what the shown issues waste: the list and
  // its Pareto add up to the same whole.
  // With the evidence check the Pareto is on one unit, the calls affected, and a window issue takes the failed calls over its control's rate.
  const excess = new Map(
    [...windowFindings.facts].flatMap(([id, facts]) =>
      typeof facts.excessFailures === "number" ? [[id, facts.excessFailures] as const] : [],
    ),
  );
  const allWaste = wasteOf(
    timelines,
    instances,
    toolMedians(timelines, t),
    options.requireEvidence ? { unit: "calls", excess } : {},
  );
  // A burst shown without its error (the error is too small for a row) carries its own failed calls.
  const burstCauses = !options.requireEvidence
    ? []
    : problems
        .filter((problem) => problem.kind === "error_burst")
        .flatMap((burst) => {
          const cause = allWaste.causes.find(
            (one) => one.problemId === `error_group:${burst.subjectKey}`,
          );
          if (!cause || cause.wastedCalls === 0) return [];
          const part = Math.min(1, burst.calls / cause.wastedCalls);
          return [
            {
              ...cause,
              problemId: burst.id,
              kind: burst.kind,
              group: problemGroup(burst),
              wastedCalls: Math.round(cause.wastedCalls * part),
              failedCalls: Math.round(cause.failedCalls * part),
              wastedMs: cause.wastedMs * part,
              share: cause.share * part,
            },
          ];
        });
  // A pattern listed to look at claims no waste: nothing says its calls were not needed.
  const noWasteClaim = new Set(
    problems
      .filter(
        (problem) => problem.metrics.lookAt === true && !LOOK_AT_CLAIMS_WASTE.has(problem.kind),
      )
      .map((problem) => problem.id),
  );
  const shownCauses = [
    ...allWaste.causes.filter(
      (cause) => shown.has(cause.problemId) && !noWasteClaim.has(cause.problemId),
    ),
    ...burstCauses,
  ].sort(
    (a, b) =>
      b.share - a.share ||
      b.wastedMs - a.wastedMs ||
      b.sessions - a.sessions ||
      (a.problemId < b.problemId ? -1 : 1),
  );
  const shownShare = shownCauses.reduce((total, cause) => total + cause.share, 0);
  const waste = {
    ...allWaste,
    causes: shownCauses.map((cause) => ({
      ...cause,
      share: shownShare > 0 ? cause.share / shownShare : 0,
    })),
  };
  const sessions = sessionLines(timelines, shownInstances, shownErrors);
  const failed = timelines.flatMap((timeline) =>
    timeline.calls.filter((call) => call.outcome === "error"),
  );
  return {
    totals: {
      sessions: sessions.length,
      sessionsWithProblems: sessions.filter((session) => session.problems > 0).length,
      calls: sessions.reduce((total, session) => total + session.calls, 0),
      errors: failed.length,
      noDetailErrors: errors
        .filter((group) => group.error.noDetail)
        .reduce((total, group) => total + group.count, 0),
      unfinishedCalls: sessions.reduce((total, session) => total + session.unfinishedCalls, 0),
      toolMs: sessions.reduce((total, session) => total + session.toolMs, 0),
      waitedMs: timelines.reduce(
        (total, timeline) =>
          total + timeline.calls.reduce((sum, call) => sum + (call.waitedMs ?? 0), 0),
        0,
      ),
      failedMs: failed.reduce((total, call) => total + (call.tookMs ?? 0), 0),
      costUsd: sumUsd(sessions.map((session) => session.costUsd)),
      pricedSessions: sessions.filter((session) => session.costUsd !== null).length,
      tokens: sessions.reduce((total, session) => total + session.tokens, 0),
      tokensMeasured: timelines.some(tokensMeasuredIn),
      cachedTokens: timelines.reduce(
        (total, timeline) =>
          total + timeline.modelCalls.reduce((sum, call) => sum + call.cachedTokens, 0),
        0,
      ),
    },
    problems,
    errors: shownErrors,
    sessions,
    waste,
    telemetry,
    gaps: telemetryGaps(telemetry),
    ...(options.requireEvidence ? { withheld, minor } : {}),
    ...(untimed
      ? { untimedTools: [...untimed].map(([toolId, reason]) => ({ toolId, reason })) }
      : {}),
    ...(options.whereabouts
      ? {
          unlisted: unlisted.sort(compareProblems),
          whereabouts: {
            occurrences: shownInstances.map((instance) => ({
              problemId: `${instance.kind}:${instance.subjectKey}`,
              sessionId: instance.sessionId,
              startAt: instance.startAt,
              endAt: instance.endAt,
            })),
            failedCalls: timelines.flatMap(({ sessionId, calls }) =>
              calls
                .filter((call) => call.outcome === "error")
                .map((call) => ({
                  sessionId,
                  at: call.at,
                  toolId: call.toolId,
                  errorGroup: errorGroupId(call.toolId, fingerprintError(call.error)),
                })),
            ),
          },
        }
      : {}),
  };
}
