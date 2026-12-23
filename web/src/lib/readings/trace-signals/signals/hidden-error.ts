/**
 * An error hidden in an OK tool result: the one rule Agent health's
 * `hidden_error` issue (`trace-problems/detect-result.ts`) and task
 * completion's `hidden_error` cause (`outcomes/endings/hidden-error.ts`) both
 * read, so the two agree on the same calls. Pure.
 *
 * A call is a hidden error when it reported OK and ingest classed its result
 * text as an error (payload `result_error`, `resultErrorOf`). Calls ingested
 * before `result_error` existed carry no class, so they are never one.
 */

/** The classes ingest's `resultErrorOf` writes: the only values of `result_error` read. */
export const HIDDEN_ERROR_CLASSES = [
  "exception",
  "denied",
  "timeout",
  "http",
  "error",
  "failed",
] as const;
export type HiddenErrorClass = (typeof HIDDEN_ERROR_CLASSES)[number];

const CLASSES: ReadonlySet<string> = new Set(HIDDEN_ERROR_CLASSES);

/** The agent called the same tool again within this many tool calls: it saw the error. */
export const RETRY_WITHIN = 1;

/** What the rule needs of one tool call. */
export interface RetryCall {
  toolId: string;
  /** The run (OTel trace) the call belongs to; a retry is in the same run. */
  traceId?: string | null;
}

/** The agent's next call (within {@link RETRY_WITHIN}) in the same run is the same tool: it saw that the call failed. */
export function retriedAtOnce(calls: readonly RetryCall[], index: number): boolean {
  const call = calls[index];
  if (!call) return false;
  return calls
    .slice(index + 1, index + 1 + RETRY_WITHIN)
    .some(
      (other) => (other.traceId ?? null) === (call.traceId ?? null) && other.toolId === call.toolId,
    );
}

/** One tool call of a run, in the run's order, as the turn rule reads it. */
export interface RunToolCall extends RetryCall {
  /** Epoch ms the call started. */
  at: number;
  /** The call reported OK (not `invoke_error`). */
  ok: boolean;
  /** Payload `result_error`: the error class its result opens with; null when none or not captured. */
  resultError: string | null;
}

/** The call holds a hidden error: it reported OK and its result opens with an error. */
export function isHiddenError(call: Pick<RunToolCall, "ok" | "resultError">): boolean {
  return call.ok && call.resultError !== null && CLASSES.has(call.resultError);
}

/**
 * The run's last effective call of some tool holds a hidden error the agent
 * did not call again: that error class, else null. `calls` are the run's tool
 * calls in order. A tool's effective call is its last one in the run: a
 * retry, at once or later, supersedes the earlier call, so a working retry
 * clears the error. A hidden error the agent went on past, calling other
 * tools, is still the tool's last word, so the work it stood for did not
 * happen. Each call the rule reads is one Agent health's `hidden_error` issue
 * reads too (an unretried hidden error); the issue also counts an error the
 * agent retried later, which the turn does not.
 */
export function runEndsOnHiddenError(calls: readonly RunToolCall[]): HiddenErrorClass | null {
  const index = hiddenErrorCallIndex(calls);
  return index === null ? null : (calls[index]!.resultError as HiddenErrorClass);
}

/**
 * The call {@link runEndsOnHiddenError} reads its error from: the latest
 * tool's last call that holds a hidden error. Its index in `calls`, else null.
 * The turn page marks this call.
 */
export function hiddenErrorCallIndex(
  calls: readonly Pick<RunToolCall, "toolId" | "ok" | "resultError">[],
): number | null {
  const lastOfTool = new Map<string, number>();
  calls.forEach((call, index) => {
    lastOfTool.set(call.toolId, index);
  });
  for (let index = calls.length - 1; index >= 0; index -= 1) {
    const call = calls[index];
    // A tool's last call is never retried at once: no later call of it exists.
    if (call && lastOfTool.get(call.toolId) === index && isHiddenError(call)) return index;
  }
  return null;
}
