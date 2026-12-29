import {
  answeredAtEnd,
  modelCallCutOff,
  type RunModelCall,
} from "@/lib/readings/trace-signals/signals/cut-off";
import {
  type Cause,
  type CauseKind,
  type ContrastResult,
  causeHolds,
  contrast,
  RUN_DRIVER_KINDS,
  type Tally,
} from "./contrast";
import type { WindowFindings } from "./detect-window";
import type {
  ModelCall,
  ProblemInstance,
  ProblemMetric,
  RunSummary,
  SessionTimeline,
  ToolCall,
} from "./types";

/**
 * Runs that ended without an answer. A run is one OTel trace. It ended
 * without an answer when its last model call was cut off and no span of it
 * ended on an error, so nothing reads it as a failure.
 *
 * How a cut-off call is read depends on what the project reports:
 * - where its model calls report finish reasons, by the rule Agent health
 *   reads "Aborted" with (`modelCallCutOff`);
 * - where none do, a last model call with no output tokens, but only where
 *   most runs report output tokens (`MIN_TOKEN_SHARE`): there, no tokens means
 *   the model did not answer, not that usage is missing.
 *
 * Task completion is not read: a run counts on its own trace.
 *
 * Two causes are looked for, and the issue stands without either:
 * - a time limit: most of these runs stop at one time, which runs that answer
 *   almost never reach;
 * - a driver: what the runs have in common (many tool calls, one tool, one
 *   tool in a run of many calls), several times as often as the other runs,
 *   in both halves of the window.
 *
 * Beside them, where the runs' tool calls carry their time, a cause of time is
 * searched with the strict minimums of `contrast.ts`: runs that spend this
 * many seconds or more in tool calls end this way far more often. It is the
 * cause shown only when it explains more than the driver; the driver and its
 * facts stay as they are. With it come the tools that time goes to.
 *
 * Nothing here says how to change the agent, so the issue carries no fix. Pure.
 */

const MIN_RUNS = 50;
/** Ends that fall within this ratio of each other share one limit. */
const LIMIT_SPREAD = 1.02;
const MIN_AT_LIMIT = 10;
const MIN_AT_LIMIT_SHARE = 0.3;
/** A limit is seconds, not a run that never started. */
const MIN_LIMIT_MS = 5_000;
/** Runs that answered and took as long as the limit: at most this share of them. */
const MAX_ANSWERED_OVER_SHARE = 0.005;
const DRIVER_MIN_RUNS = 20;
const DRIVER_MIN_HITS = 10;
/** Without finish reasons, no output tokens says the model did not answer only where at least this share of runs reports them. */
const MIN_TOKEN_SHARE = 0.8;
/** Tool time is searched only where at least this share of the runs with tool calls carry it. */
export const TIMED_MIN_SHARE = 0.8;
/** The kinds the search for a cause of time compares: the driver's, and the time spent in tool calls. */
const TIME_KINDS: readonly CauseKind[] = [...RUN_DRIVER_KINDS, "tool_time"];
/** The tools a cause of time names, at most. */
const TIME_TOOLS = 3;
/** With coverage, the second search also asks whether time outside tool calls is the cause. */
const SECOND_KINDS: readonly CauseKind[] = [...TIME_KINDS, "model_time"];
/**
 * A run counts as idle at its end when nothing happened in its last half and
 * for at least this long: it waited for its next message and was closed, it
 * did not stop mid-work.
 */
const IDLE_MIN_MS = 60_000;

const round = (value: number, places = 4): number =>
  Math.round(value * 10 ** places) / 10 ** places;

const rate = (tally: Tally): number => (tally.runs > 0 ? tally.hit / tally.runs : 0);

export interface RunCalls {
  sessionId: string;
  calls: ToolCall[];
  models: ModelCall[];
}

/** The tool calls and model calls of each run, by trace id, with the session they ran in. */
export function callsByRun(timelines: readonly SessionTimeline[]): Map<string, RunCalls> {
  const out = new Map<string, RunCalls>();
  const entryOf = (traceId: string, sessionId: string): RunCalls => {
    const entry = out.get(traceId) ?? { sessionId, calls: [], models: [] };
    out.set(traceId, entry);
    return entry;
  };
  for (const timeline of timelines) {
    for (const call of timeline.calls) {
      if (call.traceId) entryOf(call.traceId, timeline.sessionId).calls.push(call);
    }
    for (const model of timeline.modelCalls) {
      if (model.traceId) entryOf(model.traceId, timeline.sessionId).models.push(model);
    }
  }
  return out;
}

/** The run's model calls in time order. */
const inOrder = (models: readonly ModelCall[]): ModelCall[] =>
  [...models].sort((a, b) => a.at - b.at);

const hasFinishReason = (model: ModelCall): boolean => (model.finishReason?.trim() ?? "") !== "";

/** Whether the run's last model call was cut off, read call by call in time order as Agent health reads it. */
function cutOffByFinishReason(models: readonly ModelCall[]): boolean {
  let aborted = false;
  let reportsEndings = false;
  for (const model of inOrder(models)) {
    const failed = model.failed === true;
    const finishReason = model.finishReason ?? null;
    aborted = modelCallCutOff(
      { finishReason, outputTokens: model.outputTokens, failed },
      reportsEndings,
    );
    reportsEndings ||= !failed && hasFinishReason(model) && model.outputTokens > 0;
  }
  return aborted;
}

/** A model call as the shared rules read it: an output count that was not sent is null, never 0. */
const runCallOf = (model: ModelCall): RunModelCall => ({
  at: model.at,
  tookMs: model.tookMs ?? null,
  finishReason: model.finishReason ?? null,
  outputTokens: model.outputReported === false ? null : model.outputTokens,
  failed: model.failed === true,
});

/** Where the project reports no finish reasons: the run's last model call returned no output tokens and did not fail, and no call beside it answered. */
function cutOffByTokens(models: readonly ModelCall[]): boolean {
  const last = inOrder(models).at(-1);
  return (
    last !== undefined &&
    last.failed !== true &&
    last.outputTokens === 0 &&
    !answeredAtEnd(models.map(runCallOf))
  );
}

/** How a run of this window is read as ended without an answer; null where neither finish reasons nor output tokens say it. */
export function cutOffReader(
  models: readonly (readonly ModelCall[])[],
): ((models: readonly ModelCall[]) => boolean) | null {
  const endings = endingsReadOf(models);
  return endings === null
    ? null
    : endings === "finish_reason"
      ? cutOffByFinishReason
      : cutOffByTokens;
}

/** How the project's runs are read: by finish reason, by output tokens, or not at all (null). */
export type EndingsRead = "finish_reason" | "tokens";

function endingsReadOf(models: readonly (readonly ModelCall[])[]): EndingsRead | null {
  if (models.some((run) => run.some(hasFinishReason))) return "finish_reason";
  const withTokens = models.filter((run) => run.some((model) => model.outputTokens > 0)).length;
  return models.length > 0 && withTokens >= MIN_TOKEN_SHARE * models.length ? "tokens" : null;
}

/** The lowest end of the densest cluster of ends: where the most of them fall within {@link LIMIT_SPREAD} of it. */
function densestEnd(durations: readonly number[]): { at: number; count: number } {
  const sorted = [...durations].sort((a, b) => a - b);
  let best = { at: 0, count: 0 };
  let j = 0;
  for (let i = 0; i < sorted.length; i += 1) {
    if (j < i) j = i;
    while (j + 1 < sorted.length && sorted[j + 1]! <= sorted[i]! * LIMIT_SPREAD) j += 1;
    if (j - i + 1 > best.count) best = { at: sorted[i]!, count: j - i + 1 };
  }
  return best;
}

/** One run as the driver search reads it. */
interface ScopeRun {
  at: number;
  calls: number;
  /** How many times the run called each tool. */
  tools: ReadonlyMap<string, number>;
  /** It ended without an answer. */
  hit: boolean;
  /** The time it spent in tool calls; null where its calls carry no time. */
  toolMs?: number | null;
}

/** The time a call took of its run: its share of the time some call ran; a call still running when the run stopped, the time it ran. */
function callMs(call: ToolCall, runEnd: number): number | null {
  if (call.waitedMs !== null) return call.waitedMs;
  return call.outcome === "unfinished" ? Math.max(0, runEnd - call.at) : null;
}

/** The time a run spent in tool calls: none without a call, null where no call carries a time. */
function toolMsOf(run: RunSummary, calls: readonly ToolCall[]): number | null {
  if (calls.length === 0) return 0;
  const times = calls.flatMap((call) => {
    const ms = callMs(call, run.at + run.durationMs);
    return ms === null ? [] : [ms];
  });
  return times.length > 0 ? times.reduce((total, ms) => total + ms, 0) : null;
}

/** How much of the runs with the issue a cause explains: the share of them it covers, by the gap between the two rates. */
const explains = (cause: Cause, hits: number): number =>
  hits > 0 ? (cause.with.hit / hits) * (rate(cause.with) - rate(cause.without)) : 0;

export type RunDriverKind = "calls" | "tool" | "tool_calls";

export interface RunDriver {
  kind: RunDriverKind;
  /** Set on `tool` and `tool_calls`. */
  toolId: string | null;
  /** Set on `calls` and `tool_calls`: this many tool calls or more. */
  calls: number | null;
  with: Tally;
  without: Tally;
}

/**
 * What the runs without an answer have in common, several times as often as
 * the other runs and in both halves of the window: the number of tool calls,
 * one tool, or one tool in a run of that many calls. A tool is named only
 * when it explains more than the number of calls alone. Null when none holds.
 * The search is `contrast.ts`'s, with these three kinds and these minimums.
 */
export function runDriver(runs: readonly ScopeRun[]): RunDriver | null {
  return driverOf(driverSearch(runs));
}

function driverSearch(runs: readonly ScopeRun[]): ContrastResult {
  return contrast(runs, {
    kinds: RUN_DRIVER_KINDS,
    minRuns: DRIVER_MIN_RUNS,
    minHits: DRIVER_MIN_HITS,
    minOther: 1,
    minZ: 0,
  });
}

function driverOf({ cause }: ContrastResult): RunDriver | null {
  if (!cause) return null;
  return {
    kind: cause.kind as RunDriverKind,
    toolId: cause.toolId,
    calls: cause.calls,
    with: cause.with,
    without: cause.without,
  };
}

/** The single subject of the kind: one issue a project. */
export const NO_ANSWER_SUBJECT = "runs";

/** Runs that ended without an answer, as occurrences, with the window's facts. */
export function detectNoAnswerRuns(
  runs: readonly RunSummary[],
  timelines: readonly SessionTimeline[],
  /** Tools whose time is a wait or a sub-agent's work (`waits.ts`): said so where a cause of time names one. */
  untimed?: ReadonlySet<string>,
  /**
   * Read more carefully (`sessionIssues`): a run whose last model call
   * sent no output count is not known to have no answer, and a run idle in its
   * second half was closed, not cut; both are counted apart. A second search
   * looks for the cause of the runs the first cause does not cover.
   */
  coverage = false,
): WindowFindings {
  const none: WindowFindings = { instances: [], facts: new Map() };
  const byRun = callsByRun(timelines);
  // A run is read by its model calls: without one, nothing says how it ended.
  const withModels = runs.flatMap((run) => {
    const entry = byRun.get(run.traceId);
    return entry && entry.models.length > 0 ? [{ run, entry }] : [];
  });
  if (withModels.length < MIN_RUNS) return none;
  const endings = endingsReadOf(withModels.map(({ entry }) => entry.models));
  if (endings === null) return none;
  const cutOff = endings === "finish_reason" ? cutOffByFinishReason : cutOffByTokens;
  // A run with an error ended on a failure, which the error issues read: it neither answered nor ended silently.
  const judged = withModels
    .filter(({ run }) => !run.failed)
    .map(({ run, entry }) => {
      const noAnswer = cutOff(entry.models);
      // With coverage, what a cut-off reading can't tell: an unknown output count, or a run left idle and closed.
      // Read by tokens alone, a last call that sent no output count may have answered: unclear. Read by finish
      // reasons, a call with neither after calls that reported both is the abort signal itself.
      const unclear = coverage && noAnswer && endings === "tokens" && endedUnreported(entry.models);
      const idle = coverage && noAnswer && !unclear && idleAtEnd(run, entry);
      return { run, entry, noAnswer, unclear, idle };
    });
  const read = judged.filter((one) => !one.unclear && !one.idle);
  const answered = read.filter((one) => !one.noAnswer);
  const counted = read.filter((one) => one.noAnswer);
  if (counted.length === 0) return none;

  const cluster = densestEnd(counted.map((one) => one.run.durationMs));
  const answeredOver = answered.filter((one) => one.run.durationMs >= cluster.at).length;
  const limitMs =
    cluster.count >= MIN_AT_LIMIT &&
    cluster.count >= MIN_AT_LIMIT_SHARE * counted.length &&
    cluster.at >= MIN_LIMIT_MS &&
    answeredOver <= MAX_ANSWERED_OVER_SHARE * answered.length
      ? cluster.at
      : null;

  const units = read.map(({ run, entry, noAnswer: hit }): ScopeRun => {
    const tools = new Map<string, number>();
    for (const call of entry.calls) tools.set(call.toolId, (tools.get(call.toolId) ?? 0) + 1);
    const toolMs = toolMsOf(run, entry.calls);
    return {
      at: run.at,
      calls: entry.calls.length,
      tools,
      hit,
      toolMs,
      ...(coverage
        ? { modelMs: toolMs === null ? null : Math.max(0, run.durationMs - toolMs) }
        : {}),
    };
  });
  const search = driverSearch(units);
  const driver = driverOf(search);
  // A cause of time: searched only where the runs' calls carry their time, and shown only when it explains more than the driver.
  const withCalls = units.filter((unit) => unit.calls > 0);
  const timed = withCalls.filter((unit) => unit.toolMs !== null).length;
  const timeSearch =
    withCalls.length > 0 && timed >= TIMED_MIN_SHARE * withCalls.length
      ? contrast(units, { kinds: TIME_KINDS })
      : null;
  const timeCause =
    timeSearch?.cause?.kind === "tool_time" &&
    (!search.cause ||
      explains(timeSearch.cause, counted.length) > explains(search.cause, counted.length))
      ? timeSearch.cause
      : null;
  const timeFacts = timeCause
    ? timeToolFacts(
        read.filter(
          (one, index) => one.noAnswer && (units[index]!.toolMs ?? -1) >= timeCause.calls!,
        ),
        untimed,
      )
    : null;

  // With coverage: the runs the first cause leaves out, searched again, so the cause covers more of them.
  const first = timeCause ?? search.cause;
  const second =
    coverage && first
      ? contrast(
          units.filter((unit) => !causeHolds(unit, first)),
          { kinds: SECOND_KINDS },
        ).cause
      : null;
  const coverageFacts: Record<string, ProblemMetric> | null =
    coverage && first
      ? {
          causeCovers: first.with.hit,
          ...(second
            ? {
                secondCauseKind: second.kind,
                ...(second.toolId === null ? {} : { secondCauseTool: second.toolId }),
                ...(second.calls === null ? {} : { secondCauseCalls: second.calls }),
                secondCauseHit: second.with.hit,
                secondCauseRuns: second.with.runs,
                secondCauseOtherHit: second.without.hit,
                secondCauseOtherRuns: second.without.runs,
              }
            : {}),
        }
      : null;
  const causeFacts =
    timeFacts || coverageFacts ? { ...(timeFacts ?? {}), ...(coverageFacts ?? {}) } : null;

  const instances: ProblemInstance[] = counted.map(({ run, entry }) => {
    const calls = [...entry.calls].sort((a, b) => a.at - b.at);
    return {
      kind: "run_no_answer",
      subjectKey: NO_ANSWER_SUBJECT,
      toolIds: [],
      sessionId: entry.sessionId,
      traceId: run.traceId,
      startAt: run.at,
      endAt: run.at + run.durationMs,
      calls: calls.length,
      toolMs: calls.reduce((total, call) => total + (call.tookMs ?? 0), 0),
      argsBytes: calls.reduce((total, call) => total + (call.argsBytes ?? 0), 0),
      eventId: calls.at(-1)?.eventId ?? run.traceId,
      eventIds: calls.map((call) => call.eventId),
      costUsd: null,
      tokens: 0,
      metrics: { runMs: run.durationMs },
    };
  });
  const facts: Record<string, ProblemMetric> = {
    runs: read.length,
    answeredRuns: answered.length,
    noAnswerRuns: counted.length,
    endingsRead: endings,
    lostMs: counted.reduce((total, one) => total + one.run.durationMs, 0),
    noAnswerRate: round(counted.length / read.length),
    scopeSessions: new Set(read.map((one) => one.entry.sessionId)).size,
    ...(coverage
      ? {
          unclearRuns: judged.filter((one) => one.unclear).length,
          idleRuns: judged.filter((one) => one.idle).length,
        }
      : {}),
    ...(limitMs === null
      ? {}
      : {
          limitMs,
          atLimit: counted.filter((one) => one.run.durationMs >= limitMs).length,
          answeredOverLimit: answeredOver,
        }),
    ...(driver
      ? {
          driverKind: driver.kind,
          ...(driver.toolId === null ? {} : { driverTool: driver.toolId }),
          ...(driver.calls === null ? {} : { driverCalls: driver.calls }),
          driverHit: driver.with.hit,
          driverRuns: driver.with.runs,
          driverRate: round(rate(driver.with)),
          otherHit: driver.without.hit,
          otherRuns: driver.without.runs,
          otherRate: round(rate(driver.without)),
        }
      : {}),
  };
  const key = `run_no_answer:${NO_ANSWER_SUBJECT}`;
  return {
    instances,
    facts: new Map([[key, facts]]),
    causes: new Map([[key, timeCause ? timeSearch! : search]]),
    ...(causeFacts ? { causeFacts: new Map([[key, causeFacts]]) } : {}),
  };
}

/** Whether the run's last model call sent no output count and no finish reason: how it ended is not known. */
function endedUnreported(models: readonly ModelCall[]): boolean {
  const last = inOrder(models).at(-1);
  return last !== undefined && last.outputReported === false && !hasFinishReason(last);
}

/** When the run last did something: the end of its last tool call or model call. */
function lastActivityAt(run: RunSummary, entry: RunCalls): number {
  const end = run.at + run.durationMs;
  let last = run.at;
  for (const call of entry.calls) {
    const ms = call.tookMs ?? (call.outcome === "unfinished" ? end - call.at : 0);
    last = Math.max(last, call.at + ms);
  }
  for (const model of entry.models) last = Math.max(last, model.at + (model.tookMs ?? 0));
  return Math.min(end, last);
}

/** Whether the run sat idle through its second half: closed while it waited, not cut while it worked. */
function idleAtEnd(run: RunSummary, entry: RunCalls): boolean {
  const gap = run.at + run.durationMs - lastActivityAt(run, entry);
  return gap >= IDLE_MIN_MS && gap >= run.durationMs / 2;
}

/** Runs whose lengths gather at one ceiling far over the usual run. */
const CUT = {
  /** Runs at the ceiling, at least. */
  minRuns: 10,
  /** The ceiling is this many times the median run, at least. */
  minRatio: 10,
  /** Of the runs at the ceiling, this share at most runs longer than it. */
  maxLongerShare: 0.1,
  /** A run still worked at its end when it did something this close to it: this long, or this share of its length. */
  workingMs: 60_000,
  workingShare: 0.05,
} as const;

/** The single subject of the kind: one issue a project. */
export const TIME_LIMIT_SUBJECT = "runs";

/** One run as the time-limit rule reads it. */
export interface LimitRun {
  traceId: string;
  /** Epoch ms the run started. */
  at: number;
  durationMs: number;
  /** A span of the run ended with an error status. */
  failed: boolean;
  /** When the run last did something ({@link lastActivityAt}); null when none of its calls is known. */
  lastActiveAt: number | null;
  /** Its last model call gave no answer the traces can read: there is none, its output count is unknown, or it sent none. */
  unanswered: boolean;
}

/** What the time-limit rule found over a window's runs. */
export interface TimeLimitCuts {
  /** The limit: the lowest end of the densest cluster of long runs. */
  ceiling: number;
  medianRunMs: number;
  /** Runs that ended at the ceiling. */
  atCeiling: number;
  /** Of them, the ones that sat idle at their end: closed, not cut. */
  idle: number;
  /** Runs longer than the ceiling. */
  longer: number;
  /** The runs a time limit cut: at the ceiling, still working, and failed or unanswered. */
  cut: LimitRun[];
}

/**
 * Runs cut at a time limit: run lengths gather at one ceiling, far over the
 * usual run, few runs pass it, and the runs there still worked at their end and
 * failed or ended without an answer the traces can read. Runs at the ceiling
 * that sat idle were closed, not cut. A window rule: the window's run lengths
 * are the baseline, so too few runs read nothing. Agent health's
 * `time_limit_cut` ({@link detectTimeLimitCut}) and task completion's
 * `time_limit_cut` (`outcomes/endings/time-limit-cut.ts`) both read the cut
 * runs from here. Null when the window holds no such limit.
 */
export function timeLimitCuts(runs: readonly LimitRun[]): TimeLimitCuts | null {
  if (runs.length < MIN_RUNS) return null;
  const lengths = runs.map((run) => run.durationMs).sort((a, b) => a - b);
  const median = lengths[Math.floor((lengths.length - 1) / 2)] ?? 0;
  const p90 = lengths[Math.floor(0.9 * (lengths.length - 1))] ?? 0;
  const cluster = densestEnd(lengths.filter((ms) => ms >= p90));
  const ceiling = cluster.at;
  if (cluster.count < CUT.minRuns || ceiling < MIN_LIMIT_MS || ceiling < CUT.minRatio * median)
    return null;
  const top = ceiling * LIMIT_SPREAD;
  const longer = runs.filter((run) => run.durationMs > top).length;
  if (longer > CUT.maxLongerShare * cluster.count) return null;
  const atCeiling = runs.filter((run) => run.durationMs >= ceiling && run.durationMs <= top);
  const read = atCeiling.map((run) => {
    const working =
      run.lastActiveAt !== null &&
      run.at + run.durationMs - run.lastActiveAt <=
        Math.max(CUT.workingMs, CUT.workingShare * run.durationMs);
    return { run, working, cut: working && (run.failed || run.unanswered) };
  });
  const cut = read.filter((one) => one.cut).map((one) => one.run);
  if (cut.length < CUT.minRuns) return null;
  return {
    ceiling,
    medianRunMs: median,
    atCeiling: atCeiling.length,
    idle: read.filter((one) => !one.working).length,
    longer,
    cut,
  };
}

/** A window run as {@link timeLimitCuts} reads it, from its summary and its calls. */
function limitRunOf(run: RunSummary, entry: RunCalls | null): LimitRun {
  const last = entry ? inOrder(entry.models).at(-1) : undefined;
  return {
    traceId: run.traceId,
    at: run.at,
    durationMs: run.durationMs,
    failed: run.failed,
    lastActiveAt: entry === null ? null : lastActivityAt(run, entry),
    unanswered:
      last === undefined ||
      ((last.outputReported === false || last.outputTokens === 0) &&
        !answeredAtEnd(entry!.models.map(runCallOf))),
  };
}

/**
 * Runs cut at a time limit ({@link timeLimitCuts}), one occurrence each. No
 * fix: no run passes the limit, so the traces can't show what a longer one
 * would do.
 */
export function detectTimeLimitCut(
  runs: readonly RunSummary[],
  timelines: readonly SessionTimeline[],
): WindowFindings {
  const none: WindowFindings = { instances: [], facts: new Map() };
  const byRun = callsByRun(timelines);
  const found = timeLimitCuts(runs.map((run) => limitRunOf(run, byRun.get(run.traceId) ?? null)));
  if (found === null) return none;
  const instances: ProblemInstance[] = found.cut.map((run) => {
    const entry = byRun.get(run.traceId)!;
    const calls = [...entry.calls].sort((a, b) => a.at - b.at);
    return {
      kind: "time_limit_cut",
      subjectKey: TIME_LIMIT_SUBJECT,
      toolIds: [],
      sessionId: entry.sessionId,
      traceId: run.traceId,
      startAt: run.at,
      endAt: run.at + run.durationMs,
      calls: calls.length,
      toolMs: calls.reduce((total, call) => total + (call.tookMs ?? 0), 0),
      argsBytes: calls.reduce((total, call) => total + (call.argsBytes ?? 0), 0),
      eventId: calls.at(-1)?.eventId ?? run.traceId,
      eventIds: calls.map((call) => call.eventId),
      costUsd: null,
      tokens: 0,
      metrics: { runMs: run.durationMs },
    };
  });
  const facts: Record<string, ProblemMetric> = {
    runs: runs.length,
    limitMs: found.ceiling,
    medianRunMs: found.medianRunMs,
    atLimitRuns: found.atCeiling,
    cutRuns: found.cut.length,
    failedCutRuns: found.cut.filter((run) => run.failed).length,
    idleRuns: found.idle,
    longerRuns: found.longer,
    cutRate: round(found.cut.length / runs.length),
    lostMs: found.cut.reduce((total, run) => total + run.durationMs, 0),
    scopeSessions: new Set([...byRun.values()].map((entry) => entry.sessionId)).size,
  };
  return { instances, facts: new Map([[`time_limit_cut:${TIME_LIMIT_SUBJECT}`, facts]]) };
}

/** Where the tool time of the runs a cause of time covers goes: the tools that take most of it, and tool time's share of the runs' time. */
function timeToolFacts(
  covered: readonly { run: RunSummary; entry: RunCalls }[],
  untimed: ReadonlySet<string> | undefined,
): Record<string, ProblemMetric> {
  const byTool = new Map<string, number>();
  let toolMs = 0;
  let runMs = 0;
  for (const { run, entry } of covered) {
    runMs += run.durationMs;
    for (const call of entry.calls) {
      const ms = callMs(call, run.at + run.durationMs) ?? 0;
      toolMs += ms;
      byTool.set(call.toolId, (byTool.get(call.toolId) ?? 0) + ms);
    }
  }
  const top = [...byTool]
    .filter(([, ms]) => ms > 0)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, TIME_TOOLS);
  const facts: Record<string, ProblemMetric> = {
    ...(runMs > 0 ? { causeToolTimeShare: round(Math.min(1, toolMs / runMs)) } : {}),
  };
  top.forEach(([toolId, ms], index) => {
    const name = index === 0 ? "causeTimeTool" : `causeTimeTool${index + 1}`;
    facts[name] = toolId;
    facts[`${name}Share`] = round(ms / toolMs);
    if (untimed?.has(toolId)) facts[`${name}Waits`] = true;
  });
  return facts;
}
