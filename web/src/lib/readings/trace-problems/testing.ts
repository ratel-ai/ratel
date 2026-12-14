import type { ProblemEventRow } from "./types";

/**
 * Test support: one session's rows written a step at a time, as the SDK lane
 * (a start and an end or error per call) or the OTel lane (one row per call,
 * with an argument hash) would have left them.
 */

export interface CallOptions {
  /** The call fails with this message. */
  error?: string | null;
  /** How long the call took. */
  ms?: number;
  /** Argument bytes (SDK lane). */
  bytes?: number | null;
  /** Argument hash: the call is written as the OTel lane writes it, one row. */
  hash?: string;
  /** Time since the step before ended. */
  gapMs?: number;
  /** Only the start is written. */
  unfinished?: boolean;
  /** The name the agent asked for. */
  requested?: string;
}

export interface SessionBuilder {
  readonly rows: ProblemEventRow[];
  call(toolId: string, options?: CallOptions): SessionBuilder;
  /** The same call `times` times. */
  calls(times: number, toolId: string, options?: CallOptions): SessionBuilder;
  search(gapMs?: number): SessionBuilder;
  model(inputTokens: number, outputTokens: number, model?: string): SessionBuilder;
  /** Let time pass. */
  wait(ms: number): SessionBuilder;
}

export const TEST_T0 = Date.UTC(2026, 10, 1);
/** A model `lib/pricing.ts` has a price for. */
export const PRICED_MODEL = "claude-sonnet-4-5";

/** `segment`: the harness or agent every call of the session names. */
export function testSession(
  sessionId: string,
  startAt: number = TEST_T0,
  segment?: string,
): SessionBuilder {
  const rows: ProblemEventRow[] = [];
  const blank = {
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
  };
  let clock = startAt;
  let n = 0;
  const next = () => {
    n += 1;
    return `${sessionId}-${String(n).padStart(4, "0")}`;
  };
  const api: SessionBuilder = {
    rows,
    call(toolId, options = {}) {
      const {
        error,
        ms = 100,
        bytes = 50,
        hash,
        gapMs = 1_000,
        unfinished = false,
        requested,
      } = options;
      const failed = error !== undefined;
      clock += gapMs;
      const invocationId = next();
      const end = {
        ...blank,
        type: failed ? "invoke_error" : "invoke_end",
        toolId,
        tookMs: ms,
        error: failed ? error : null,
        requestedToolId: requested ?? null,
      };
      if (hash !== undefined) {
        rows.push({ ...end, id: `${invocationId}-e`, at: clock, argHash: hash });
      } else {
        rows.push({
          ...blank,
          id: `${invocationId}-s`,
          type: "invoke_start",
          at: clock,
          invocationId,
          toolId,
          argsBytes: bytes,
          requestedToolId: requested ?? null,
        });
        if (!unfinished)
          rows.push({ ...end, id: `${invocationId}-e`, at: clock + ms, invocationId });
      }
      clock += ms;
      return api;
    },
    calls(times, toolId, options) {
      for (let i = 0; i < times; i += 1) api.call(toolId, options);
      return api;
    },
    search(gapMs = 500) {
      clock += gapMs;
      rows.push({ ...blank, id: `${next()}-q`, type: "search", at: clock, tookMs: 5 });
      return api;
    },
    model(inputTokens, outputTokens, model = PRICED_MODEL) {
      clock += 100;
      rows.push({
        ...blank,
        id: `${next()}-m`,
        type: "otlp_model_call",
        at: clock,
        model,
        inputTokens,
        outputTokens,
      });
      return api;
    },
    wait(ms) {
      clock += ms;
      return api;
    },
  };
  return api;
}
