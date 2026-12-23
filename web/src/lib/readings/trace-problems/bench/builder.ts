import { PRICED_MODEL } from "../testing";
import type { ProblemEventRow, RunSummary } from "../types";

/**
 * The bench's row writer: one session's rows a step at a time, with the run
 * (OTel trace) a step belongs to, the harness it ran in and a model call's
 * finish reason. Every call is written the way the OTel lane writes it: one row,
 * with an argument hash. Ids are made from the session id and a counter, so a
 * build is the same every time.
 */

export interface BenchCallOptions {
  /** The call fails with this message. */
  error?: string;
  ms?: number;
  /** Argument bytes. */
  bytes?: number;
  /** Argument hash; a new one per call when left out. */
  hash?: string;
  /** Time since the step before ended. */
  gapMs?: number;
  /** The name the agent asked for, when another tool ran. */
  requested?: string;
  /** The call's result was captured: `ok`, or the class of failure its text opens with. */
  result?: string;
  /** Model calls a sub-agent makes while the call runs, spread over its time. */
  inside?: number;
}

export interface BenchModelOptions {
  /** The model's name; the priced test model when left out. */
  model?: string;
  input?: number;
  /** Output tokens; null: the call reported no usage. */
  output?: number | null;
  /** Of the output, reasoning tokens; left out: none reported. */
  reasoning?: number;
  finishReason?: string | null;
  gapMs?: number;
  /** The call's stored cost; priced on read from the model's name when left out. */
  costUsd?: number;
}

export interface BenchSession {
  readonly sessionId: string;
  readonly rows: ProblemEventRow[];
  /** The id of the last row written: the step a fault is planted at. */
  readonly lastId: string;
  /** The time the session is at now. */
  readonly now: number;
  call(toolId: string, options?: BenchCallOptions): BenchSession;
  search(gapMs?: number): BenchSession;
  model(options?: BenchModelOptions): BenchSession;
  wait(ms: number): BenchSession;
  /** The steps written from now on belong to this run. */
  run(traceId: string | null): BenchSession;
}

export function benchSession(
  sessionId: string,
  startAt: number,
  segment: string | null = null,
): BenchSession {
  const rows: ProblemEventRow[] = [];
  let clock = startAt;
  let n = 0;
  let lastId = "";
  let traceId: string | null = null;
  const blank = () => ({
    sessionId,
    invocationId: null,
    toolId: null,
    tookMs: null,
    error: null,
    argsBytes: null,
    argHash: null,
    requestedToolId: null,
    model: null,
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
    ...(segment ? { segment } : {}),
    ...(traceId ? { traceId } : {}),
  });
  const next = (suffix: string) => {
    n += 1;
    lastId = `${sessionId}-${String(n).padStart(4, "0")}-${suffix}`;
    return lastId;
  };
  const api: BenchSession = {
    sessionId,
    rows,
    get lastId() {
      return lastId;
    },
    get now() {
      return clock;
    },
    call(toolId, options = {}) {
      const { error, ms = 200, bytes = 300, gapMs = 800, requested } = options;
      clock += gapMs;
      const id = next("c");
      rows.push({
        ...blank(),
        id,
        type: error === undefined ? "invoke_end" : "invoke_error",
        at: clock,
        toolId,
        tookMs: ms,
        error: error ?? null,
        argsBytes: bytes,
        argHash: options.hash ?? `${id}-args`,
        requestedToolId: requested ?? null,
        ...(options.result === undefined
          ? {}
          : {
              resultCaptured: true,
              resultError: options.result === "ok" ? null : options.result,
            }),
      });
      for (let i = 0; i < (options.inside ?? 0); i += 1) {
        rows.push({
          ...blank(),
          id: `${id}-m${i}`,
          type: "otlp_model_call",
          at: clock + Math.round((ms * (i + 1)) / ((options.inside ?? 0) + 1)),
          model: PRICED_MODEL,
          inputTokens: 1_500,
          outputTokens: 200,
          finishReason: "tool_calls",
        });
      }
      clock += ms;
      return api;
    },
    search(gapMs = 400) {
      clock += gapMs;
      rows.push({ ...blank(), id: next("q"), type: "search", at: clock, tookMs: 5 });
      return api;
    },
    model(options = {}) {
      const { input = 2_000, output = 300, finishReason = null, gapMs = 300 } = options;
      clock += gapMs;
      rows.push({
        ...blank(),
        id: next("m"),
        type: "otlp_model_call",
        at: clock,
        model: options.model ?? PRICED_MODEL,
        inputTokens: input,
        outputTokens: output,
        finishReason,
        ...(options.reasoning === undefined ? {} : { reasoningTokens: options.reasoning }),
        ...(options.costUsd === undefined ? {} : { costUsd: options.costUsd }),
      });
      return api;
    },
    wait(ms) {
      clock += ms;
      return api;
    },
    run(id) {
      traceId = id;
      return api;
    },
  };
  return api;
}

/** A seeded generator, so the bench is the same on every build. */
export function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let x = state;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** A whole number from `min` to `max`, both included. */
export const between = (random: () => number, min: number, max: number): number =>
  min + Math.floor(random() * (max - min + 1));

/** A run's summary, from the rows written while it ran. */
export function runSummary(
  traceId: string,
  rows: readonly ProblemEventRow[],
  failed = false,
  release?: string,
  task?: string,
): RunSummary {
  const own = rows.filter((row) => row.traceId === traceId);
  const start = Math.min(...own.map((row) => row.at));
  const end = Math.max(...own.map((row) => row.at + (row.tookMs ?? 0)));
  return {
    traceId,
    at: start,
    durationMs: end - start,
    failed,
    ...(release ? { release } : {}),
    ...(task ? { task } : {}),
  };
}
