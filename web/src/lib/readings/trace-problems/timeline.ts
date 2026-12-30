import { costFor } from "@/lib/ingest/pricing";
import type { ModelCall, ProblemEventRow, SessionTimeline, TimelineStep, ToolCall } from "./types";

/**
 * Rows to sessions: every session's tool calls, searches and model calls in
 * the order they happened. The SDK sends a start and then an end or an error
 * with the same `invocation_id`, and the two become one call. An end or error
 * that came alone is a whole call by itself: the OTel lane writes one row per
 * call, gateway and skill calls are single rows, and a start can fall outside
 * the window. A start whose end never came stays as an unfinished call.
 */

const START = "invoke_start";
const END_OK: ReadonlySet<string> = new Set(["invoke_end", "gateway_invoke", "skill_invoke"]);
const END_ERROR: ReadonlySet<string> = new Set(["invoke_error", "gateway_error"]);
const SEARCH: ReadonlySet<string> = new Set(["search", "gateway_search"]);
const MODEL_CALL = "otlp_model_call";
/** The type of a model call's row. */
export const MODEL_CALL_TYPE = MODEL_CALL;

/** The types of a row that says a call failed: it carries the tool and the error by itself, with or without a start. */
export const CALL_ERROR_EVENT_TYPES: readonly string[] = [...END_ERROR];

/** The types of a row that ends a call and carries how long it took. */
export const CALL_END_EVENT_TYPES: readonly string[] = [...END_OK, ...END_ERROR];

/** The event types the reader asks the database for. */
export const PROBLEM_EVENT_TYPES: readonly string[] = [
  START,
  ...END_OK,
  ...END_ERROR,
  ...SEARCH,
  MODEL_CALL,
];

function argsOf(row: ProblemEventRow): Pick<ToolCall, "argsKey" | "argsExact" | "argsBytes"> {
  if (row.argHash)
    return { argsKey: `h:${row.argHash}`, argsExact: true, argsBytes: row.argsBytes };
  if (row.argsBytes !== null)
    return { argsKey: `s:${row.argsBytes}`, argsExact: false, argsBytes: row.argsBytes };
  return { argsKey: null, argsExact: false, argsBytes: null };
}

function modelCallOf(row: ProblemEventRow): ModelCall {
  const costUsd =
    row.costUsd ??
    costFor(
      row.model,
      { input_tokens: row.inputTokens, output_tokens: row.outputTokens },
      undefined,
      new Date(row.at),
    );
  const inputTokens = row.inputTokens ?? 0;
  const outputTokens = row.outputTokens ?? 0;
  const cachedTokens = Math.min(inputTokens, Math.max(0, row.cachedTokens ?? 0));
  return {
    at: row.at,
    eventId: row.id,
    model: row.model,
    costUsd,
    tokens: inputTokens + outputTokens,
    inputTokens,
    outputTokens,
    cachedTokens,
    traceId: row.traceId ?? null,
    finishReason: row.finishReason ?? null,
    failed: row.error !== null && row.error !== undefined,
    // Said only where the row sent no output tokens: there, 0 is unknown, not "no answer".
    ...(row.outputTokens === null || row.outputTokens === undefined
      ? { outputReported: false }
      : {}),
    ...(typeof row.reasoningTokens === "number" ? { reasoningTokens: row.reasoningTokens } : {}),
    ...(typeof row.tookMs === "number" ? { tookMs: row.tookMs } : {}),
  };
}

/** What the call's captured result says, set only where it was captured, so other timelines are as before. */
function resultOf(
  row: ProblemEventRow,
  failed: boolean,
): Pick<ToolCall, "resultError" | "resultCaptured"> {
  if (!row.resultCaptured && !row.resultError) return {};
  return {
    resultCaptured: true,
    ...(!failed && row.resultError ? { resultError: row.resultError } : {}),
  };
}

/** By time; a start before the end that shares its timestamp; then by id, so the order never depends on how the rows came. */
function inOrder(a: ProblemEventRow, b: ProblemEventRow): number {
  return (
    a.at - b.at ||
    Number(b.type === START) - Number(a.type === START) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

function buildSession(sessionId: string, rows: readonly ProblemEventRow[]): SessionTimeline {
  const steps: TimelineStep[] = [];
  const calls: ToolCall[] = [];
  const modelCalls: ModelCall[] = [];
  const open = new Map<string, ToolCall>();

  for (const row of [...rows].sort(inOrder)) {
    if (row.type === MODEL_CALL) {
      modelCalls.push(modelCallOf(row));
      continue;
    }
    if (SEARCH.has(row.type)) {
      steps.push({ kind: "search", search: { eventId: row.id, at: row.at } });
      continue;
    }
    const failed = END_ERROR.has(row.type);
    const started = row.type === START;
    if (!row.toolId || (!started && !failed && !END_OK.has(row.type))) continue;

    const opened = !started && row.invocationId ? open.get(row.invocationId) : undefined;
    if (opened) {
      open.delete(row.invocationId!);
      opened.eventId = row.id;
      opened.outcome = failed ? "error" : "ok";
      opened.tookMs = row.tookMs;
      opened.error = failed ? (row.error ?? "") : null;
      opened.requestedToolId ??= row.requestedToolId;
      opened.segment ??= row.segment ?? null;
      opened.traceId ??= row.traceId ?? null;
      if (opened.argsKey === null) Object.assign(opened, argsOf(row));
      Object.assign(opened, resultOf(row, failed));
      continue;
    }
    const call: ToolCall = {
      eventId: row.id,
      toolId: row.toolId,
      at: row.at,
      outcome: started ? "unfinished" : failed ? "error" : "ok",
      tookMs: started ? null : row.tookMs,
      error: failed ? (row.error ?? "") : null,
      requestedToolId: row.requestedToolId,
      segment: row.segment ?? null,
      waitedMs: null,
      traceId: row.traceId ?? null,
      ...argsOf(row),
      ...resultOf(row, failed),
    };
    if (started && row.invocationId) open.set(row.invocationId, call);
    calls.push(call);
    steps.push({ kind: "call", call });
  }
  assignWaitedTime(calls);
  return { sessionId, steps, calls, modelCalls };
}

/**
 * Each call's waited time: a sweep over the session's call intervals, where a
 * stretch that k calls run through is shared k ways. A call that ran beside
 * another for its whole length waits half of it; one that ran alone, all of
 * it. Their sum is the time the session had some call running.
 */
export function assignWaitedTime(calls: readonly ToolCall[]): void {
  const edges: { at: number; open: boolean; call: ToolCall }[] = [];
  for (const call of calls) {
    call.waitedMs = call.tookMs === null ? null : 0;
    if (call.tookMs === null || call.tookMs <= 0) continue;
    edges.push({ at: call.at, open: true, call }, { at: call.at + call.tookMs, open: false, call });
  }
  // Closes before opens at the same instant, so back-to-back calls never share.
  edges.sort((a, b) => a.at - b.at || Number(a.open) - Number(b.open));
  const running = new Set<ToolCall>();
  let last = 0;
  for (const edge of edges) {
    if (running.size > 0 && edge.at > last) {
      const share = (edge.at - last) / running.size;
      for (const call of running) call.waitedMs = (call.waitedMs ?? 0) + share;
    }
    last = edge.at;
    if (edge.open) running.add(edge.call);
    else running.delete(edge.call);
  }
  for (const call of calls) if (call.waitedMs !== null) call.waitedMs = Math.round(call.waitedMs);
}

/** Every session of the rows, oldest first. Rows without a session are left out. */
export function buildTimelines(rows: readonly ProblemEventRow[]): SessionTimeline[] {
  const bySession = new Map<string, ProblemEventRow[]>();
  for (const row of rows) {
    if (!row.sessionId) continue;
    const list = bySession.get(row.sessionId);
    if (list) list.push(row);
    else bySession.set(row.sessionId, [row]);
  }
  const startOf = (list: readonly ProblemEventRow[]) =>
    list.reduce((min, row) => Math.min(min, row.at), Infinity);
  return [...bySession]
    .map(([sessionId, list]) => ({ sessionId, startAt: startOf(list), list }))
    .sort((a, b) => a.startAt - b.startAt || (a.sessionId < b.sessionId ? -1 : 1))
    .map(({ sessionId, list }) => buildSession(sessionId, list));
}

/** Money to the precision it is stored at (`numeric(12,6)`), so a sum does not depend on the order it was added in. */
export const roundUsd = (usd: number): number => Math.round(usd * 1_000_000) / 1_000_000;

/** The sum of the costs that are known; null when none is. */
export function sumUsd(values: readonly (number | null)[]): number | null {
  const priced = values.filter((value): value is number => value !== null);
  return priced.length > 0 ? roundUsd(priced.reduce((total, value) => total + value, 0)) : null;
}

/**
 * Model spend while something happened in a session: the priced model calls
 * after its first call and up to the next call after its last (the round trip
 * that read its result), or to the end of the session when no call follows.
 * Null when the session sent no priced model call; never estimated.
 */
/** Bytes of argument text per token, the usual rule of thumb for English and JSON. */
export const BYTES_PER_TOKEN = 4;

/** Whether the session sent model calls with token counts, so its tokens are measured, not estimated. */
export const tokensMeasuredIn = (timeline: SessionTimeline): boolean =>
  timeline.modelCalls.some((call) => call.tokens > 0);

/**
 * Tokens while something happened in a session. Measured when the session
 * sent model calls with token counts: the tokens of the model calls over the
 * same span as {@link costBetween}. Estimated otherwise, from the arguments
 * the calls carried ({@link BYTES_PER_TOKEN} bytes a token): a floor, since
 * the context each round trip reads again is not in such traces.
 */
export function tokensBetween(
  timeline: SessionTimeline,
  startAt: number,
  endAt: number,
  argsBytes: number,
): number {
  if (!tokensMeasuredIn(timeline)) return Math.round(argsBytes / BYTES_PER_TOKEN);
  const until = timeline.calls.find((call) => call.at > endAt)?.at ?? Infinity;
  return timeline.modelCalls.reduce(
    (total, call) => (call.at > startAt && call.at <= until ? total + call.tokens : total),
    0,
  );
}

export function costBetween(
  timeline: SessionTimeline,
  startAt: number,
  endAt: number,
): number | null {
  const priced = timeline.modelCalls.filter((call) => call.costUsd !== null);
  if (priced.length === 0) return null;
  const until = timeline.calls.find((call) => call.at > endAt)?.at ?? Infinity;
  return roundUsd(
    priced.reduce(
      (total, call) =>
        call.at > startAt && call.at <= until ? total + (call.costUsd ?? 0) : total,
      0,
    ),
  );
}

/** From the first to the last event of the timelines, in ms: the window, when the caller has none to give. */
export function timelineSpanMs(timelines: readonly SessionTimeline[]): number {
  let first = Infinity;
  let last = -Infinity;
  for (const timeline of timelines) {
    for (const at of [
      ...timeline.steps.map((step) => (step.kind === "call" ? step.call.at : step.search.at)),
      ...timeline.modelCalls.map((call) => call.at),
    ]) {
      if (at < first) first = at;
      if (at > last) last = at;
    }
  }
  return last >= first ? last - first : 0;
}
