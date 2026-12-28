/**
 * The rule that says a model call was cut off: Agent health's "Aborted" turn
 * (`otel-facts.ts`) reads a run with it. Session issues' "Ended without an
 * answer" (`readings/trace-problems/detect-run.ts`) and task completion
 * (`outcomes/run.ts`, behind `sessionIssues`) read a run with
 * {@link runEndedWithoutAnswer}, so both say the same of the same run. Task
 * completion also reads an answer cut at the output limit ({@link runEnding}),
 * by the rule Agent health's `answer_truncated` reads. Pure,
 * with no import, so the rules that run in the browser bundle can share it.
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

/**
 * Finish reasons that say the model reached its output limit (lower case):
 * OpenAI and OTel `length`, Anthropic and Bedrock `max_tokens`, Gemini
 * `MAX_TOKENS`.
 */
const LIMIT_FINISH_REASONS: ReadonlySet<string> = new Set([
  "length",
  "max_tokens",
  "max_output_tokens",
  "model_length",
]);

/**
 * Whether a model call stopped at its output limit: the answer is cut, and
 * the span still ends OK. Agent health's "Answer cut at the output limit"
 * (`answer_truncated`) and task completion's `answer_cut` both read it.
 */
export function stoppedAtLimit(call: { finishReason?: string | null }): boolean {
  return LIMIT_FINISH_REASONS.has(call.finishReason?.trim().toLowerCase() ?? "");
}

/** One model call of a run, in the order the run's calls are read. */
export interface RunModelCall extends ModelCallEnding {
  /** Epoch ms the call happened: the run's calls are read in this order. */
  at: number;
  /** How long the call took; null or absent where its row carries no time. */
  tookMs?: number | null;
}

/** When the call ended; when it started, where its length is not known. */
const endOf = (call: RunModelCall): number => call.at + (call.tookMs ?? 0);

/**
 * Model calls that end this close to the run's last one are its close together:
 * an SDK that writes one usage record per model at the end writes them at once,
 * in no order that says which one held the answer.
 */
const CLOSING_MS = 1_000;

/**
 * Whether the run's close shows an answer: a call that did not fail ended with
 * the run's last model call, at or after `after`, and either ended its turn by
 * itself or, where it names no finish reason, wrote output. Read before any rule
 * that takes a missing sign for a failure. A call is placed by its **end**: one
 * span may hold the whole run, from before its first tool call to its answer.
 */
export function answeredAtEnd(
  calls: readonly RunModelCall[],
  after: number = Number.NEGATIVE_INFINITY,
): boolean {
  const close = Math.max(...calls.map(endOf)) - CLOSING_MS;
  return calls.some(
    (call) =>
      !call.failed &&
      endOf(call) >= close &&
      endOf(call) >= after &&
      (hasFinishReason(call) ? stoppedByItself(call) : (call.outputTokens ?? 0) > 0),
  );
}

/**
 * How a project's runs are read as ended without an answer: by finish reason
 * where any model call reports one, else by output tokens.
 */
export type EndingsRead = "finish_reason" | "tokens";

/** Without finish reasons, no output tokens says the model did not answer only where at least this share of runs reports them. */
export const MIN_TOKEN_SHARE = 0.8;
/** The fewest runs that share is read over. */
export const MIN_TOKEN_RUNS = 50;

/** Whether the call reported how it ended. */
export const hasFinishReason = (call: ModelCallEnding): boolean =>
  (call.finishReason?.trim() ?? "") !== "";

/**
 * How the runs can be read, from their model calls: `finish_reason` where any
 * call reports one; `tokens` where none does but at least
 * {@link MIN_TOKEN_SHARE} of {@link MIN_TOKEN_RUNS} or more runs report output
 * tokens; null where neither holds, and then no run is read as ended without
 * an answer: the gaps prove nothing.
 */
export function endingsReadOf(runs: readonly (readonly ModelCallEnding[])[]): EndingsRead | null {
  const read = runs.filter((calls) => calls.length > 0);
  if (read.some((calls) => calls.some(hasFinishReason))) return "finish_reason";
  if (read.length < MIN_TOKEN_RUNS) return null;
  const withTokens = read.filter((calls) => calls.some((call) => (call.outputTokens ?? 0) > 0));
  return withTokens.length >= MIN_TOKEN_SHARE * read.length ? "tokens" : null;
}

/**
 * Whether a run ended without an answer: its last model call was cut off.
 * Read by finish reason, call by call in time order as Agent health reads
 * "Aborted" ({@link modelCallCutOff}); or, where the project reports no
 * finish reasons, a last model call that did not fail and returned no output
 * tokens, with no answer beside it ({@link answeredAtEnd}). A last call that sent
 * no output count says nothing ({@link endingUnreported}). A run with no model
 * call is never read as one.
 */
export function runEndedWithoutAnswer(
  calls: readonly RunModelCall[],
  endings: EndingsRead,
): boolean {
  const ordered = [...calls].sort((a, b) => a.at - b.at);
  if (endings === "tokens") {
    const last = ordered.at(-1);
    return last !== undefined && !last.failed && last.outputTokens === 0 && !answeredAtEnd(ordered);
  }
  let aborted = false;
  let reportsEndings = false;
  for (const call of ordered) {
    aborted = modelCallCutOff(call, reportsEndings);
    reportsEndings ||= !call.failed && hasFinishReason(call) && (call.outputTokens ?? 0) > 0;
  }
  return aborted;
}

/**
 * Whether nothing says how the run ended, where runs are read by output tokens:
 * its last model call sent neither an output count nor a finish reason, and no
 * call beside it shows an answer. It may have answered, so it is never a failure.
 */
export function endingUnreported(calls: readonly RunModelCall[], endings: EndingsRead): boolean {
  const last = [...calls].sort((a, b) => a.at - b.at).at(-1);
  return (
    endings === "tokens" &&
    last !== undefined &&
    !last.failed &&
    last.outputTokens === null &&
    !answeredAtEnd(calls)
  );
}

/**
 * How a run ended without a whole answer, with no error to show for it:
 * - `no_answer`: its last model call was cut off ({@link runEndedWithoutAnswer});
 * - `answer_cut`: its last model call stopped at the output limit
 *   ({@link stoppedAtLimit}), so the answer the person got is cut. A limit on
 *   an earlier call the agent went on from is not read, and neither is one of
 *   a helper beside the answer ({@link answeredAtEnd}).
 * Null when the run ended on a whole answer, or its last call failed: a
 * failure is read as one of its own.
 */
export function runEnding(
  calls: readonly RunModelCall[],
  endings: EndingsRead,
): "no_answer" | "answer_cut" | null {
  if (runEndedWithoutAnswer(calls, endings)) return "no_answer";
  const last = [...calls].sort((a, b) => a.at - b.at).at(-1);
  return last !== undefined && !last.failed && stoppedAtLimit(last) && !answeredAtEnd(calls)
    ? "answer_cut"
    : null;
}

/**
 * Whether a run that stopped at the output limit had written a whole answer
 * before: a call ended its turn by itself, with output, after the run's last
 * call that asked for a tool. The call that hit the limit may be a helper's (a
 * chat title, an output check), so the answer may be whole.
 */
export function answeredBeforeLimit(calls: readonly RunModelCall[]): boolean {
  const asked = Math.max(...calls.filter(askedForTool).map((call) => call.at));
  return calls.some(
    (call) =>
      !call.failed && stoppedByItself(call) && call.outputTokens !== 0 && endOf(call) > asked,
  );
}

/** A run's model call with the reasoning tokens it reported (null or absent: none reported). */
export interface ReasonedModelCall extends RunModelCall {
  reasoningTokens?: number | null;
}

/**
 * Finish reasons that say the model ended its turn by itself (lower case):
 * OpenAI and OTel `stop`, Gemini `STOP`, Anthropic `end_turn` and
 * `stop_sequence`.
 */
const STOP_FINISH_REASONS: ReadonlySet<string> = new Set(["stop", "end_turn", "stop_sequence"]);

/** Whether a model call ended its turn by itself ({@link STOP_FINISH_REASONS}). */
export function stoppedByItself(call: { finishReason?: string | null }): boolean {
  return STOP_FINISH_REASONS.has(call.finishReason?.trim().toLowerCase() ?? "");
}

/** Whether any call of the run reports its reasoning tokens: only then is "all output was reasoning" read. */
export function reportsReasoning(calls: readonly ReasonedModelCall[]): boolean {
  return calls.some((call) => call.reasoningTokens !== null && call.reasoningTokens !== undefined);
}

/**
 * Whether a run ended on an empty answer: its last model call ended its turn
 * by itself ({@link stoppedByItself}) and gave no visible text. Either it
 * returned 0 output tokens, or, where the run's calls report reasoning tokens
 * ({@link reportsReasoning}), every output token went to reasoning. More
 * reasoning than output means the provider counts the two apart, so the output
 * is visible text. A call that reported no output count is never read: no usage
 * proves nothing. A call that failed is a failure of its own.
 */
export function runEndedEmpty(calls: readonly ReasonedModelCall[]): boolean {
  const last = [...calls].sort((a, b) => a.at - b.at).at(-1);
  if (last === undefined || last.failed || !stoppedByItself(last)) return false;
  if (last.outputTokens === null) return false;
  if (last.outputTokens === 0) return true;
  const reasoning = last.reasoningTokens ?? null;
  return reportsReasoning(calls) && reasoning === last.outputTokens;
}

/**
 * Finish reasons that say the model asked for a tool (lower case): OTel and
 * Ratel's ingest `tool_call`, OpenAI `tool_calls` and the older
 * `function_call`, the Vercel AI SDK `tool-calls`, Anthropic `tool_use`.
 */
const TOOL_FINISH_REASONS: ReadonlySet<string> = new Set([
  "tool_call",
  "tool_calls",
  "tool-calls",
  "function_call",
  "tool_use",
]);

/** Whether a model call ended by asking for a tool. */
export function askedForTool(call: { finishReason?: string | null }): boolean {
  return TOOL_FINISH_REASONS.has(call.finishReason?.trim().toLowerCase() ?? "");
}

/**
 * Whether a run stopped with a tool call pending: its last model call asked
 * for a tool ({@link askedForTool}) and no tool call of the run started at or
 * after that call started. A step cap, a crash or a restart ended the run
 * before the tool ran, so no answer came. `toolStarts` are the epoch ms the
 * run's tool calls started. A last call that failed is a failure of its own,
 * a run with no model call is never read, and neither is one whose close shows
 * an answer ({@link answeredAtEnd}): its records were written together.
 */
export function runEndedOnPendingTool(
  calls: readonly RunModelCall[],
  toolStarts: readonly number[],
): boolean {
  const last = [...calls].sort((a, b) => a.at - b.at).at(-1);
  if (last === undefined || last.failed || !askedForTool(last)) return false;
  return !toolStarts.some((at) => at >= last.at) && !answeredAtEnd(calls);
}
