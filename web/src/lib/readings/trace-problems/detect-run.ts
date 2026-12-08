import { modelCallCutOff } from "@/lib/readings/trace-signals/signals/cut-off";
import { type ContrastResult, contrast, RUN_DRIVER_KINDS, type Tally } from "./contrast";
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

const round = (value: number, places = 4): number =>
  Math.round(value * 10 ** places) / 10 ** places;

const rate = (tally: Tally): number => (tally.runs > 0 ? tally.hit / tally.runs : 0);

interface RunCalls {
  sessionId: string;
  calls: ToolCall[];
  models: ModelCall[];
}

/** The tool calls and model calls of each run, by trace id, with the session they ran in. */
function callsByRun(timelines: readonly SessionTimeline[]): Map<string, RunCalls> {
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

/** Where the project reports no finish reasons: the run's last model call returned no output tokens and did not fail. */
function cutOffByTokens(models: readonly ModelCall[]): boolean {
  const last = inOrder(models).at(-1);
  return last !== undefined && last.failed !== true && last.outputTokens === 0;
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
}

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
  const read = withModels
    .filter(({ run }) => !run.failed)
    .map(({ run, entry }) => ({ run, entry, noAnswer: cutOff(entry.models) }));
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

  const search = driverSearch(
    read.map(({ run, entry, noAnswer: hit }) => {
      const tools = new Map<string, number>();
      for (const call of entry.calls) tools.set(call.toolId, (tools.get(call.toolId) ?? 0) + 1);
      return { at: run.at, calls: entry.calls.length, tools, hit };
    }),
  );
  const driver = driverOf(search);

  const instances: ProblemInstance[] = counted.map(({ run, entry }) => {
    const calls = [...entry.calls].sort((a, b) => a.at - b.at);
    return {
      kind: "run_no_answer",
      subjectKey: NO_ANSWER_SUBJECT,
      toolIds: [],
      sessionId: entry.sessionId,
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
  return { instances, facts: new Map([[key, facts]]), causes: new Map([[key, search]]) };
}
