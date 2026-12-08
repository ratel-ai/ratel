import type { WindowFindings } from "./detect-window";
import { sumUsd } from "./timeline";
import type { ModelCall, ProblemInstance, ProblemMetric, SessionTimeline, ToolCall } from "./types";

/**
 * The issues read from model calls alone, over the whole window:
 *
 * - answer cut by the output limit (`answer_truncated`): a model call whose
 *   finish reason says it stopped at its output limit. Read only where the
 *   project's model calls report finish reasons at all; a call that reports
 *   none is never read as cut. A stop the caller asked for (`aborted`,
 *   `cancelled`) is a run that ended without an answer, read by
 *   `detect-run.ts`, never here.
 * - context that keeps growing (`context_growth`): a run (one OTel trace, else
 *   one session) whose model calls send more input tokens at almost every
 *   step, until the last sends several times what the first did. Read only
 *   where model calls are sent one per step. The step where the growth starts
 *   and the tool called most while it grew are kept.
 *
 * Neither carries a fix here: what to change is read from the cause. Pure.
 */

const round = (value: number, places = 4): number =>
  Math.round(value * 10 ** places) / 10 ** places;

/** Finish reasons that say the model reached its output limit (OpenAI and OTel `length`, Anthropic and Bedrock `max_tokens`, Gemini `MAX_TOKENS`). */
const LIMIT_REASONS: ReadonlySet<string> = new Set([
  "length",
  "max_tokens",
  "max_output_tokens",
  "model_length",
]);

const hasReason = (call: ModelCall) => (call.finishReason?.trim() ?? "") !== "";

/** Whether the call stopped at its output limit. */
export function stoppedAtLimit(call: Pick<ModelCall, "finishReason">): boolean {
  return LIMIT_REASONS.has(call.finishReason?.trim().toLowerCase() ?? "");
}

/** The single subject of each kind: one issue a project. */
export const TRUNCATED_SUBJECT = "answers";
export const GROWTH_SUBJECT = "runs";

/** The value most of the list holds, and how many hold it; null on an empty list. */
function mode(values: readonly number[]): { value: number; count: number } | null {
  const counts = new Map<number, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  let best: { value: number; count: number } | null = null;
  for (const [value, count] of counts)
    if (!best || count > best.count || (count === best.count && value < best.value))
      best = { value, count };
  return best;
}

function modelInstance(
  timeline: SessionTimeline,
  kind: ProblemInstance["kind"],
  subjectKey: string,
  models: readonly ModelCall[],
  calls: readonly ToolCall[],
  metrics: Record<string, ProblemMetric>,
): ProblemInstance {
  const startAt = Math.min(models[0]!.at, calls[0]?.at ?? Infinity);
  const endAt = Math.max(models[models.length - 1]!.at, calls[calls.length - 1]?.at ?? 0);
  const eventIds = [...models.flatMap((model) => (model.eventId ? [model.eventId] : []))];
  return {
    kind,
    subjectKey,
    toolIds: [],
    sessionId: timeline.sessionId,
    startAt,
    endAt,
    calls: calls.length,
    toolMs: calls.reduce((total, call) => total + (call.tookMs ?? 0), 0),
    argsBytes: calls.reduce((total, call) => total + (call.argsBytes ?? 0), 0),
    eventId: eventIds[0] ?? calls[0]?.eventId ?? timeline.sessionId,
    eventIds: [...eventIds, ...calls.map((call) => call.eventId)],
    costUsd: sumUsd(models.map((model) => model.costUsd)),
    tokens: models.reduce((total, model) => total + model.tokens, 0),
    metrics,
  };
}

/** Model calls cut at their output limit, one occurrence a session. */
export function detectTruncatedAnswers(timelines: readonly SessionTimeline[]): WindowFindings {
  const none: WindowFindings = { instances: [], facts: new Map() };
  const reported = timelines.flatMap((timeline) => timeline.modelCalls.filter(hasReason));
  if (reported.length === 0) return none;
  const instances: ProblemInstance[] = [];
  const cut: ModelCall[] = [];
  let continued = 0;
  for (const timeline of timelines) {
    const ordered = [...timeline.modelCalls].sort((a, b) => a.at - b.at);
    const truncated = ordered.filter(stoppedAtLimit);
    if (truncated.length === 0) continue;
    cut.push(...truncated);
    // Whether the agent went on with another model call in the same run after a cut answer.
    for (const call of truncated) {
      const after = ordered.find(
        (other) => other.at > call.at && (other.traceId ?? null) === (call.traceId ?? null),
      );
      if (after) continued += 1;
    }
    instances.push(
      modelInstance(timeline, "answer_truncated", TRUNCATED_SUBJECT, truncated, [], {
        truncated: truncated.length,
        maxOutputTokens: Math.max(...truncated.map((call) => call.outputTokens)),
      }),
    );
  }
  if (instances.length === 0) return none;
  // Cut answers that end at one output size: the limit itself.
  const limit = mode(cut.map((call) => call.outputTokens).filter((tokens) => tokens > 0));
  const byModel = new Map<string, number>();
  for (const call of cut) {
    const name = call.model ?? "";
    if (name) byModel.set(name, (byModel.get(name) ?? 0) + 1);
  }
  const topModel = [...byModel].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0];
  const facts: Record<string, ProblemMetric> = {
    modelCalls: reported.length,
    truncatedCalls: cut.length,
    truncatedRate: round(cut.length / reported.length),
    continuedAfter: continued,
    scopeSessions: timelines.filter((timeline) => timeline.modelCalls.some(hasReason)).length,
    ...(limit && limit.count >= 0.5 * cut.length ? { outputLimit: limit.value } : {}),
    ...(topModel && topModel[1] >= 0.5 * cut.length
      ? { topModel: topModel[0], topModelShare: round(topModel[1] / cut.length) }
      : {}),
  };
  return { instances, facts: new Map([[`answer_truncated:${TRUNCATED_SUBJECT}`, facts]]) };
}

/** Fewer model calls than this in a run say nothing about growth. */
export const GROWTH_MIN_CALLS = 6;
/** The last call sends at least this many times the input of the first... */
export const GROWTH_MULTIPLE = 3;
/** ...at least this many more tokens a step, on average... */
export const GROWTH_MIN_SLOPE = 2_000;
/** ...and this share of steps or more sends more than the step before. */
export const GROWTH_RISING_SHARE = 0.8;
/** Model calls per run at or above this across the window: one model call per step. */
const PER_STEP_RUN_CALLS = 3;

export interface RunUnit {
  timeline: SessionTimeline;
  models: ModelCall[];
  calls: ToolCall[];
}

/** Each run's model and tool calls in time order: by trace id where calls carry one, else the session. */
export function unitsOf(timelines: readonly SessionTimeline[]): RunUnit[] {
  const out: RunUnit[] = [];
  for (const timeline of timelines) {
    const byRun = new Map<string, RunUnit>();
    const unitOf = (traceId: string | null | undefined) => {
      const key = traceId ?? "";
      const unit = byRun.get(key) ?? { timeline, models: [], calls: [] };
      byRun.set(key, unit);
      return unit;
    };
    for (const model of timeline.modelCalls) unitOf(model.traceId).models.push(model);
    for (const call of timeline.calls) unitOf(call.traceId).calls.push(call);
    for (const unit of byRun.values()) {
      unit.models.sort((a, b) => a.at - b.at);
      unit.calls.sort((a, b) => a.at - b.at);
      out.push(unit);
    }
  }
  return out;
}

/** Where the growth of a run starts: the model call after which every step sends at least as much as the one before. */
function growthStart(inputs: readonly number[]): number {
  let start = inputs.length - 1;
  while (start > 0 && inputs[start - 1]! <= inputs[start]!) start -= 1;
  return start;
}

/** Whether a run's input tokens keep growing, by the rule above. */
export function keepsGrowing(inputs: readonly number[]): boolean {
  if (inputs.length < GROWTH_MIN_CALLS) return false;
  const first = inputs[0]!;
  const last = inputs[inputs.length - 1]!;
  if (first <= 0 || last < GROWTH_MULTIPLE * first) return false;
  if ((last - first) / (inputs.length - 1) < GROWTH_MIN_SLOPE) return false;
  let rising = 0;
  for (let i = 1; i < inputs.length; i += 1) if (inputs[i]! > inputs[i - 1]!) rising += 1;
  return rising >= GROWTH_RISING_SHARE * (inputs.length - 1);
}

/** Runs whose context keeps growing, one occurrence a run. */
export function detectContextGrowth(timelines: readonly SessionTimeline[]): WindowFindings {
  const none: WindowFindings = { instances: [], facts: new Map() };
  const units = unitsOf(timelines).filter((unit) =>
    unit.models.some((model) => model.inputTokens > 0),
  );
  if (units.length === 0) return none;
  // One model call per step: runs with tool calls carry several model calls each.
  const withCalls = units.filter((unit) => unit.calls.length > 0);
  const perRun =
    withCalls.reduce((total, unit) => total + unit.models.length, 0) /
    Math.max(1, withCalls.length);
  if (withCalls.length > 0 && perRun < PER_STEP_RUN_CALLS) return none;
  const read = units.filter((unit) => unit.models.length >= GROWTH_MIN_CALLS);
  if (read.length === 0) return none;
  const instances: ProblemInstance[] = [];
  const toolsWhileGrowing = new Map<string, number>();
  let growingCalls = 0;
  const lasts: number[] = [];
  const firsts: number[] = [];
  let cached = 0;
  let input = 0;
  for (const unit of read) {
    const inputs = unit.models.map((model) => model.inputTokens);
    if (!keepsGrowing(inputs)) continue;
    const start = growthStart(inputs);
    const from = unit.models[start]!;
    const during = unit.calls.filter((call) => call.at >= from.at);
    const counts = new Map<string, number>();
    for (const call of during) counts.set(call.toolId, (counts.get(call.toolId) ?? 0) + 1);
    const top = [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0];
    for (const [toolId, count] of counts)
      toolsWhileGrowing.set(toolId, (toolsWhileGrowing.get(toolId) ?? 0) + count);
    growingCalls += during.length;
    firsts.push(inputs[0]!);
    lasts.push(inputs[inputs.length - 1]!);
    cached += unit.models.reduce((total, model) => total + model.cachedTokens, 0);
    input += inputs.reduce((total, tokens) => total + tokens, 0);
    instances.push(
      modelInstance(
        unit.timeline,
        "context_growth",
        GROWTH_SUBJECT,
        unit.models.slice(start),
        during,
        {
          firstInput: inputs[0]!,
          lastInput: inputs[inputs.length - 1]!,
          maxLastInput: inputs[inputs.length - 1]!,
          growthSteps: inputs.length - start,
          ...(top ? { growthTool: top[0] } : {}),
        },
      ),
    );
  }
  if (instances.length === 0) return none;
  const median = (values: number[]) =>
    [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) / 2)] ?? 0;
  const top = [...toolsWhileGrowing].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0];
  const facts: Record<string, ProblemMetric> = {
    runs: read.length,
    growingRuns: instances.length,
    growingRate: round(instances.length / read.length),
    medianFirstInput: median(firsts),
    medianLastInput: median(lasts),
    cachedShare: input > 0 ? round(cached / input) : 0,
    scopeSessions: new Set(read.map((unit) => unit.timeline.sessionId)).size,
    ...(top && growingCalls > 0
      ? { growthTool: top[0], growthToolShare: round(top[1] / growingCalls) }
      : {}),
  };
  return { instances, facts: new Map([[`context_growth:${GROWTH_SUBJECT}`, facts]]) };
}
