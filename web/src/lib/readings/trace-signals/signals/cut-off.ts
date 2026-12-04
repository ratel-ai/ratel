/**
 * The rule that says a model call was cut off: Agent health's "Aborted" turn
 * (`otel-facts.ts`) and Session issues' "Ended without an answer"
 * (`readings/trace-problems/detect-run.ts`) read a run with it. Pure, with no
 * import, so the rules that run in the browser bundle can share it.
 */

/** How one model call ended, as much as the cut-off rule reads. */
export interface ModelCallEnding {
  /** As the span wrote it; null when it reported none. */
  finishReason: string | null;
  /** Null when the call reported no usage. */
  outputTokens: number | null;
  /** The span ended with an error status. */
  failed: boolean;
}

/** Finish reasons that say the caller stopped the model call (lower case). */
const ABORT_FINISH_REASONS: ReadonlySet<string> = new Set([
  "aborted",
  "abort",
  "cancelled",
  "canceled",
]);

/**
 * Whether a model call was cut off: the caller stopped it (a client timeout,
 * an abort signal) before the model answered. The span of such a call ends
 * with an OK status, so nothing else reads it as a failure. A run whose last
 * model call was cut off is **aborted**: the agent gave no answer.
 *
 * A call with an error status is never cut off: it is a failure of its own.
 * Otherwise the call is cut off when one of these is true:
 *
 * 1. Its finish reason says so ({@link ABORT_FINISH_REASONS}). This is enough
 *    alone: the SDK names the abort.
 * 2. It reports no finish reason and no output tokens, and `reportsEndings`
 *    is true: an earlier model call of the same trace reported both. The two
 *    gaps alone prove nothing, because some SDKs and streaming setups never
 *    report a finish reason or usage. The earlier call shows that this export
 *    does, so the gaps on this call mean the call did not end.
 *
 * Any other finish reason means a complete call. A run that ends on a
 * terminal tool has a last model call that asked for the tool (`tool-calls`):
 * it is complete. No duration is read: a timeout value differs per customer.
 */
export function modelCallCutOff(call: ModelCallEnding, reportsEndings: boolean): boolean {
  if (call.failed) return false;
  const reason = call.finishReason?.trim().toLowerCase() ?? "";
  if (reason.length > 0) return ABORT_FINISH_REASONS.has(reason);
  return reportsEndings && (call.outputTokens ?? 0) === 0;
}
