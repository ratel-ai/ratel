import type { ReportedOutcome } from "@/lib/ingest/otlp/derive-agent-runs";
import { AGENT_RUN_EVENT_TYPE } from "@/lib/ingest/trace-events/turns-schedule";
import type { SignalTurn } from "@/lib/readings/trace-signals/signals/types";

/**
 * What OpenTelemetry tells a signal run beyond the turn ledger's steps.
 *
 * OTLP ingest (`lib/otlp/derive-tools.ts`, `derive-model-calls.ts`) writes two
 * kinds of rows for projects with Agent health on: one `invoke_end` /
 * `invoke_error` per tool-call span (these become ledger steps), and one
 * `otlp_model_call` per model round trip (never a step). The step rows carry a
 * few facts the ledger has no column for (the error type, whether a captured
 * result was empty, an argument hash); the model-call rows carry the round
 * trips, tokens, how each call ended and, when captured, the tool menu. This module folds both into
 * {@link OtelFacts}, keyed the way the detectors look them up: by the step's
 * `trace_events` id, and by the turn's trace id (an OTLP-lane turn is one trace,
 * `turn_key = otlp:<traceId>`).
 *
 * Pure: the read lives in `otel-facts-query.ts`. Names only, never content.
 */

/** Facts of one OTLP-derived tool call, by its `trace_events` id. */
export interface OtelStepFact {
  errorType: string | null;
  /** Null when the customer does not capture results. */
  resultEmpty: boolean | null;
  /** An ok call whose captured result said the tool does not exist. */
  resultNoSuchTool?: boolean;
  /** Null when the customer does not capture arguments. */
  argHash: string | null;
  /** The agent or subagent that made the call, when the spans name it. */
  agent: string | null;
}

/** Model round trips of one trace. */
export interface OtelTraceFact {
  modelCalls: number;
  /** Input tokens summed over its model calls; 0 when {@link OtelTraceFact.tokensUnread}. */
  inputTokens: number;
  /**
   * A model call reported more input than {@link MAX_CALL_INPUT_TOKENS}: a run's usage
   * summed on one span (Beluga 3.3–3.6), so the trace's input tokens are not known and
   * the token signals do not read it.
   */
  tokensUnread?: true;
  outputTokens: number;
  /** Union of the tool names offered across the trace's model calls. */
  menus: Set<string>;
  /** Model calls that carried a captured tool menu. */
  menuCalls: number;
  /**
   * Who started the turn, from its first model call's captured prompt: a
   * system (a background task reporting back, a subagent's brief) or a
   * person. Null when no prompt was captured.
   */
  startedBy?: StartedBy | null;
  /**
   * How the customer's code said the run ended (`ratel.run.outcome`,
   * `agent.turn.outcome` on its `invoke_agent` root), when it said.
   * Preferred over what the calls suggest (`otel-day.ts`).
   */
  reportedOutcome?: ReportedOutcome | null;
  /** The trace's last model call was cut off ({@link modelCallCutOff}). */
  aborted?: boolean;
  /** The trace's last model call ended with an error status (RP-1797). */
  lastModelCallFailed?: boolean;
  /**
   * When the trace's last model call happened (epoch ms), so the last step can be told between
   * it and the last tool call (`lastStepFailedOf`, FCI-73). Absent when the row had no time.
   */
  lastModelCallAt?: number;
  /**
   * A model call of the trace reported a finish reason and output tokens: the
   * export carries both, so a later call with neither is not an SDK gap.
   */
  reportsEndings?: boolean;
}

/** How one model call ended, as much as the cut-off rule reads. */
export interface ModelCallEnding {
  /** As the span wrote it; null when it reported none. */
  finishReason: string | null;
  /** Null when the call reported no usage. */
  outputTokens: number | null;
  /** The span ended with an error status. */
  failed: boolean;
}

export type StartedBy = "system" | "person";

/**
 * The root span of one trace (RTL-410): how the run itself ended, the release
 * that ran it, and whether it sent the `ratel.run.*` summary. Read from
 * `otel_spans`, which keeps `service.version`, `error.type` and `ratel.*`.
 */
export interface OtelRootFact {
  /** The root span errored, or `ratel.run.outcome` says the run failed. */
  failed: boolean;
  /** `service.version`, when sent. */
  version: string | null;
  /** The root carried any `ratel.run.*` attribute. */
  runAttrs: boolean;
  /** The root is an `invoke_agent` span (someone's agent run), not a tool call. */
  agentRun: boolean;
}

export interface OtelFacts {
  stepFacts: Map<string, OtelStepFact>;
  traces: Map<string, OtelTraceFact>;
  /** Root spans by trace id. Absent on facts built before RTL-410 and in tests that do not need them. */
  roots?: Map<string, OtelRootFact>;
  /** Tool spans per trace, and those naming no `gen_ai.agent.name` (RTL-410). Absent as `roots`. */
  toolNaming?: Map<string, { tools: number; unnamed: number }>;
}

export { FAILED_RUN_OUTCOMES, rootFailed } from "@/lib/readings/trace-signals/signals/run-outcome";

/** One OTLP-derived `trace_events` row, as much of it as the facts need. */
export interface OtelFactRow {
  id: string;
  type: string;
  traceId: string | null;
  errorType: string | null;
  resultEmpty: boolean | null;
  /** On an ok tool call: its captured result said the tool does not exist. */
  resultNoSuchTool?: boolean | null;
  argHash: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  /** The tool names offered on a model call, when captured. */
  menu: readonly string[] | null;
  /** On a tool call: the agent that made it. Optional, so older callers need not set it. */
  agent?: string | null;
  /** On a model call: who started its turn, when its prompt was captured. */
  startedBy?: StartedBy | null;
  /** On an agent run: the outcome the customer reported for it. */
  reportedOutcome?: ReportedOutcome | null;
  /** On a model call: its finish reason. Absent on rows ingested before it was kept. */
  finishReason?: string | null;
  /** When the event happened (epoch ms). Absent when the reader does not say. */
  at?: number;
}

export const OTLP_MODEL_CALL_TYPE = "otlp_model_call";

/**
 * More input than one model call can read: above the largest context window
 * (10 million tokens), a reading is a sum over calls, not one call's input.
 */
export const MAX_CALL_INPUT_TOKENS = 10_000_000;
export const OTEL_FACT_TYPES = [
  "invoke_end",
  "invoke_error",
  AGENT_RUN_EVENT_TYPE,
  OTLP_MODEL_CALL_TYPE,
] as const;
const OTLP_TURN_KEY_PREFIX = "otlp:";
/** Finish reasons that say the caller stopped the model call (lower case). */
const ABORT_FINISH_REASONS: ReadonlySet<string> = new Set([
  "aborted",
  "abort",
  "cancelled",
  "canceled",
]);

export function emptyOtelFacts(): OtelFacts {
  return { stepFacts: new Map(), traces: new Map() };
}

/**
 * A streaming builder, so the read can page rows in without holding them.
 * Menu names repeat across thousands of model calls, so each distinct name is
 * kept once (interned) rather than once per trace.
 */
export interface OtelFactsBuilder {
  add(row: OtelFactRow): void;
  finish(): OtelFacts;
}

export function createOtelFactsBuilder(): OtelFactsBuilder {
  const facts = emptyOtelFacts();
  const interned = new Map<string, string>();
  const intern = (name: string): string => {
    const known = interned.get(name);
    if (known !== undefined) return known;
    interned.set(name, name);
    return name;
  };
  return {
    add(row) {
      if (row.type === OTLP_MODEL_CALL_TYPE) addModelCall(facts, row, intern);
      else if (row.type === AGENT_RUN_EVENT_TYPE) addRun(facts, row);
      else addStepFact(facts, row);
    },
    finish() {
      return facts;
    },
  };
}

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

function addStepFact(facts: OtelFacts, row: OtelFactRow): void {
  const errorType = row.type === "invoke_error" ? (row.errorType ?? "error") : null;
  const agent = row.agent ?? null;
  if (
    errorType === null &&
    row.resultEmpty === null &&
    !row.resultNoSuchTool &&
    row.argHash === null &&
    agent === null
  )
    return;
  facts.stepFacts.set(row.id, {
    errorType,
    resultEmpty: row.resultEmpty,
    argHash: row.argHash,
    agent,
    ...(row.resultNoSuchTool ? { resultNoSuchTool: true } : {}),
  });
}

function traceOf(facts: OtelFacts, traceId: string): OtelTraceFact {
  return (
    facts.traces.get(traceId) ?? {
      modelCalls: 0,
      inputTokens: 0,
      outputTokens: 0,
      menus: new Set<string>(),
      menuCalls: 0,
      startedBy: null,
      aborted: false,
      reportsEndings: false,
    }
  );
}

/** An agent run's reported outcome, on its trace. */
function addRun(facts: OtelFacts, row: OtelFactRow): void {
  if (!row.traceId || !row.reportedOutcome) return;
  const trace = traceOf(facts, row.traceId);
  trace.reportedOutcome = row.reportedOutcome;
  facts.traces.set(row.traceId, trace);
}

function addModelCall(facts: OtelFacts, row: OtelFactRow, intern: (name: string) => string): void {
  if (!row.traceId) return;
  const trace = traceOf(facts, row.traceId);
  // Rows arrive in time order: the first call that captured a prompt says who started the turn.
  if (!trace.startedBy && row.startedBy) trace.startedBy = row.startedBy;
  // In time order too: each call replaces the reading, so the last call decides.
  const ending: ModelCallEnding = {
    finishReason: row.finishReason ?? null,
    outputTokens: row.outputTokens,
    failed: row.errorType !== null,
  };
  trace.aborted = modelCallCutOff(ending, trace.reportsEndings ?? false);
  trace.lastModelCallFailed = ending.failed;
  if (row.at !== undefined) trace.lastModelCallAt = row.at;
  else delete trace.lastModelCallAt;
  trace.reportsEndings ||=
    !ending.failed && (ending.finishReason?.trim() ?? "") !== "" && (ending.outputTokens ?? 0) > 0;
  trace.modelCalls += 1;
  if ((row.inputTokens ?? 0) > MAX_CALL_INPUT_TOKENS) trace.tokensUnread = true;
  // Unread, the trace has no input tokens: a part of them would read as all of them.
  trace.inputTokens = trace.tokensUnread ? 0 : trace.inputTokens + (row.inputTokens ?? 0);
  trace.outputTokens += row.outputTokens ?? 0;
  const menu = (row.menu ?? []).filter((name) => typeof name === "string" && name.length > 0);
  if (menu.length > 0) {
    trace.menuCalls += 1;
    for (const name of menu) trace.menus.add(intern(name));
  }
  facts.traces.set(row.traceId, trace);
}

/** Folds rows into facts; the pure path tests use. */
export function buildOtelFacts(rows: Iterable<OtelFactRow>): OtelFacts {
  const builder = createOtelFactsBuilder();
  for (const row of rows) builder.add(row);
  return builder.finish();
}

/**
 * The trace an OTLP-lane turn covers, read from its `otlp:<traceId>` key; null
 * otherwise, as for an `otlp-run:` turn (several one-call traces of a session).
 */
export function otelTraceIdOf(turn: Pick<SignalTurn, "lane" | "turnKey">): string | null {
  if (turn.lane !== "otlp" || !turn.turnKey?.startsWith(OTLP_TURN_KEY_PREFIX)) return null;
  const id = turn.turnKey.slice(OTLP_TURN_KEY_PREFIX.length);
  return id.length > 0 ? id : null;
}
