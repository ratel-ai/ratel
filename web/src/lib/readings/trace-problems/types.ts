/**
 * Shapes of Agent health's Session issues (a problem, in code): what went wrong
 * inside sessions, read from `trace_events` with the error text kept (the turn
 * ledger is text-free, so it can say a tool fails but not why).
 *
 * - {@link ProblemEventRow}: one `trace_events` row as the reader hands it over.
 * - {@link SessionTimeline}: a session's calls, searches and model calls in order.
 * - {@link ErrorGroup}: every error of one tool and one cause, added up, with
 *   the bursts where it hit several sessions at once.
 * - {@link ProblemInstance} to {@link Problem}: one occurrence a detector found
 *   in one session, and every occurrence of one kind and subject added up.
 * - {@link SessionProblems}: one line per session.
 */

import type { TelemetryCapabilities, TelemetryGap } from "./capabilities";
import type { Cause, TestedCause } from "./contrast";
import type { IssueEvidence, WithheldCount } from "./evidence";
import type { ErrorHint } from "./hints";
import type { MinorCount } from "./importance";
import type { WasteReading } from "./waste";

/** One `trace_events` row, only the fields the detectors read. */
export interface ProblemEventRow {
  id: string;
  type: string;
  sessionId: string | null;
  /** Epoch ms: the event's own time (`occurred_at`), falling back to receipt. */
  at: number;
  invocationId: string | null;
  toolId: string | null;
  tookMs: number | null;
  /** `error_message`, or the payload's `error`. */
  error: string | null;
  /** Payload `args_size_bytes` (SDK lane). */
  argsBytes: number | null;
  /** Payload `arg_hash` (OTel lane): the same hash is the same arguments. */
  argHash: string | null;
  /** Payload `requested_tool_id`: the name the agent asked for, when it was not the tool that ran. */
  requestedToolId: string | null;
  /** A model call's model name, tokens and stored cost. */
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
  /** Where the call ran, when the trace says (the `harness` column, else the payload's `agent`): a group its calls are compared within. */
  segment?: string | null;
  /** A model call's input tokens read from the provider's cache (its span's `cached_tokens`). */
  cachedTokens?: number | null;
  /** A model call's output tokens spent on reasoning (its span's `reasoning_tokens`); null or absent when none reported. */
  reasoningTokens?: number | null;
  /** The run (OTel trace) the event belongs to, when it came through OTLP. */
  traceId?: string | null;
  /** A model call's finish reason, as its span wrote it; null when it reported none. */
  finishReason?: string | null;
  /** Payload `result_error`: the class of failure an ok call's result text opens with (ingest's `resultErrorOf`). */
  resultError?: string | null;
  /** The call's result was captured (payload `result_empty` present): what a result is read on. */
  resultCaptured?: boolean;
}

/** `unfinished` is a start whose end or error never came (or fell outside the window). */
export type CallOutcome = "ok" | "error" | "unfinished";

/** One tool call: a start paired with its end or error, or a row that is a whole call by itself. */
export interface ToolCall {
  /** The `trace_events` id a link opens: the end or error when there is one, else the start. */
  eventId: string;
  toolId: string;
  /** Epoch ms the call started (of its only row when it has one). */
  at: number;
  outcome: CallOutcome;
  tookMs: number | null;
  /** The error message as sent; null unless the call failed. */
  error: string | null;
  argsBytes: number | null;
  /** What identifies the arguments: their hash, else their size. Null when neither was sent. */
  argsKey: string | null;
  /** Whether {@link argsKey} is a hash (the same key is the same arguments) or only a size. */
  argsExact: boolean;
  requestedToolId: string | null;
  /** Where the call ran (harness or agent), when the trace says. */
  segment: string | null;
  /**
   * The part of the call's time the session waited on it: its time, with any
   * stretch other calls ran beside it shared among them. The calls of a session
   * add up to the time some call was running, never more. Null without a duration.
   */
  waitedMs: number | null;
  /** The run (OTel trace) the call belongs to; null when the event did not say. */
  traceId?: string | null;
  /** An ok call whose result text opens with a failure: its class. Absent when none, or not captured. */
  resultError?: string | null;
  /** Whether the call's result was captured at all. */
  resultCaptured?: boolean;
}

export interface SearchStep {
  eventId: string;
  at: number;
}

export interface ModelCall {
  at: number;
  /** The model call's own event, for a link. Absent on timelines built before it was kept. */
  eventId?: string;
  /** The model's name, as the span wrote it. Absent on timelines built before it was kept. */
  model?: string | null;
  /** Stored cost, else priced on read; null when the model has no price. */
  costUsd: number | null;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  /** Of the input, tokens read from the provider's cache: billed at a fraction of fresh input. */
  cachedTokens: number;
  /** The run (OTel trace) the call belongs to; null when the event did not say. */
  traceId?: string | null;
  /** As its span wrote it; null when it reported none. */
  finishReason?: string | null;
  /** The call ended on an error. */
  failed?: boolean;
  /** How long the call took, in ms; absent where its row carries no time. */
  tookMs?: number;
  /** Of the output, tokens spent on reasoning, which the person never sees; absent where the call reported none. */
  reasoningTokens?: number;
  /** False when the row sent no output tokens, so its 0 means unknown; absent when it sent them. */
  outputReported?: false;
}

/** A call or a search, in the order they happened. */
export type TimelineStep =
  | { kind: "call"; call: ToolCall }
  | { kind: "search"; search: SearchStep };

export interface SessionTimeline {
  sessionId: string;
  /** Calls and searches together, in order. */
  steps: readonly TimelineStep[];
  calls: readonly ToolCall[];
  modelCalls: readonly ModelCall[];
}

/** What an error message says went wrong, read from its words. */
export type ErrorClass =
  | "validation"
  | "not_found"
  | "permission"
  | "rate_limit"
  | "timeout"
  | "server"
  | "limit"
  /** The tool called is not there, not registered or turned off. */
  | "tool_unavailable"
  /** The call needs an account or a login that is not connected. */
  | "not_connected"
  /** The error itself names the tool to use instead. */
  | "wrong_tool"
  | "other";

export interface ErrorFingerprint {
  /** Stable key of the normalized message. */
  key: string;
  /** The message's first sentence with ids, numbers, addresses and quoted values replaced. */
  template: string;
  errorClass: ErrorClass;
  /** A bare code (`validation_failed`) or no message at all: nothing in it says what to change. */
  noDetail: boolean;
  /** Set on `wrong_tool`: the tool the message says to use instead. Read from the message; a stored issue keeps it in its hint. */
  suggestedTool?: string;
}

/** A session an error group or an issue was seen in, for a link. */
export interface ProblemExample {
  sessionId: string;
  /** The event a link opens: the newest of the session. */
  eventId: string;
  at: number;
  /** How many calls of the session it counts. */
  calls: number;
}

/** One burst of an error: several sessions hit by it within a short time. */
export interface ErrorIncident {
  startAt: number;
  endAt: number;
  errors: number;
  sessions: number;
  /** Every session the burst hit. */
  sessionIds: readonly string[];
  /** Tool time of the burst's failed calls. */
  toolMs: number;
  /** Model spend on reading those failures; null when none of its sessions sent a priced model call. */
  costUsd: number | null;
  /** Tokens: measured from model calls when the session sent them, else estimated from the arguments the calls carried (4 bytes a token). */
  tokens: number;
  /** Newest first, at most {@link MAX_EXAMPLES}. */
  examples: readonly ProblemExample[];
}

/** One aggregated error: a tool failing with one normalized message. */
export interface ErrorGroup {
  /** `<toolId>|<fingerprint key>`. */
  id: string;
  toolId: string;
  error: ErrorFingerprint;
  /** The newest raw message of the group, as sent (cut to {@link MAX_SAMPLE_CHARS}). */
  sample: string;
  /** What that message says to change, read by rules (`hints.ts`); absent when it names nothing. */
  hint?: ErrorHint;
  count: number;
  sessions: number;
  /** Every session the error was seen in, oldest first. */
  sessionIds: readonly string[];
  /** Errors after which the same tool succeeded within the next few calls of the session. */
  recovered: number;
  /** Errors that were the session's last call. */
  endedSession: number;
  /** Errors after which the same tool was called again within the next few calls and failed every time. */
  failedAgain: number;
  /** Errors after which the agent went on to other tools without trying this one again (the session went on). */
  movedOn: number;
  /**
   * Errors that came back within the fast-reject time: turned down before the
   * tool did any work, so the arguments were checked and rejected. What an error
   * without a reason can still say.
   */
  fastRejected: number;
  /** What the failed calls' arguments usually weighed (the median); null when none said. */
  failedArgsBytes: number | null;
  /** What the same tool's calls that worked usually carried (the median); null when none said, or none worked. */
  workedArgsBytes: number | null;
  /** Tool time of the calls that failed. */
  toolMs: number;
  /** Model spend on reading the failures; null when none of the sessions sent a priced model call. */
  costUsd: number | null;
  /** Tokens: measured from model calls when the session sent them, else estimated from the arguments the calls carried (4 bytes a token). */
  tokens: number;
  firstSeenAt: number;
  lastSeenAt: number;
  /** Bursts of this error across sessions, newest first. */
  incidents: readonly ErrorIncident[];
  /** Newest first, at most {@link MAX_EXAMPLES}. */
  examples: readonly ProblemExample[];
}

export const PROBLEM_KINDS = [
  "error_group",
  "error_burst",
  "retry_while_failing",
  "repeated_call",
  "call_circle",
  "slow_call",
  "large_arguments",
  "search_run",
  "guessed_tool",
  "ended_on_failure",
  "recovery_path",
  "segment_outlier",
  "change_point",
  "run_no_answer",
  "answer_truncated",
  "context_growth",
  "hidden_error",
  "fixed_call",
  "chained_calls",
  "costlier_model",
  "never_works",
  "time_limit_cut",
  "tool_pending",
  "empty_answer",
] as const;

export type ProblemKind = (typeof PROBLEM_KINDS)[number];

/** The kinds read over the whole window against a control (`detect-window.ts`): found only when the analysis requires evidence. */
export const WINDOW_PROBLEM_KINDS: readonly ProblemKind[] = [
  "recovery_path",
  "segment_outlier",
  "change_point",
  "run_no_answer",
  "answer_truncated",
  "context_growth",
  "hidden_error",
  "fixed_call",
  "chained_calls",
  "costlier_model",
  "never_works",
  "time_limit_cut",
  "tool_pending",
  "empty_answer",
];

/**
 * One run (an OTel trace) as its summary holds it: when it started, how long
 * it took, and whether a span of it ended on an error. What the run-level
 * detector reads beside the run's calls (`detect-run.ts`).
 */
export interface RunSummary {
  traceId: string;
  /** Epoch ms the run started. */
  at: number;
  durationMs: number;
  /** A span of the run ended with an error status: the run failed, it did not end silently. */
  failed: boolean;
  /** The run's release: its root span's `service.version`; null or absent when not sent. */
  release?: string | null;
  /** The task the run is one of (`trace_turns.workflow_id`); null or absent when it has none. */
  task?: string | null;
}

/** A number, name or flag a problem carries for its sentence and its detail panel. */
export type ProblemMetric = number | string | boolean | null;

/** One occurrence of a problem inside one session. */
export interface ProblemInstance {
  kind: ProblemKind;
  /** With the kind, what occurrences are added up by (a tool, a tool and an error, a set of tools). */
  subjectKey: string;
  toolIds: readonly string[];
  sessionId: string;
  /** The run (OTel trace) the occurrence is, on the kinds read run by run. */
  traceId?: string;
  startAt: number;
  endAt: number;
  /** Calls (searches, for a search run) the occurrence is made of. */
  calls: number;
  /** Tool time those calls took. */
  toolMs: number;
  /** Argument bytes those calls sent. */
  argsBytes: number;
  /** The event a link opens. */
  eventId: string;
  /**
   * Every event the occurrence is made of, in order: one per call (its end or
   * error, else its start) or per search. Set by every detector, so each call
   * of an occurrence can be marked where its session is shown.
   */
  eventIds?: readonly string[];
  /** Model spend while it happened; null when the session sent no priced model call. Never estimated. */
  costUsd: number | null;
  /** Tokens: measured from model calls when the session sent them, else estimated from the arguments the calls carried (4 bytes a token). */
  tokens: number;
  /**
   * Extra facts. When occurrences are added up a number is summed, unless its
   * name starts with `max` (the largest is kept); anything else keeps the first value.
   */
  metrics: Readonly<Record<string, ProblemMetric>>;
  /** Set on error kinds: the error the occurrence is about. */
  error?: ErrorFingerprint;
}

export type ProblemSeverity = "high" | "medium" | "low";

/** Every occurrence of one kind and subject, added up: one issue of the page. */
export interface Problem {
  /** `<kind>:<subjectKey>`. */
  id: string;
  kind: ProblemKind;
  subjectKey: string;
  toolIds: readonly string[];
  severity: ProblemSeverity;
  occurrences: number;
  calls: number;
  sessions: number;
  toolMs: number;
  argsBytes: number;
  /** Null when none of its sessions sent a priced model call. */
  costUsd: number | null;
  /** Tokens: measured from model calls when the session sent them, else estimated from the arguments the calls carried (4 bytes a token). */
  tokens: number;
  firstSeenAt: number;
  lastSeenAt: number;
  metrics: Readonly<Record<string, ProblemMetric>>;
  /** Newest first, at most {@link MAX_EXAMPLES}. */
  examples: readonly ProblemExample[];
  /** Set on error kinds. */
  error?: ErrorFingerprint;
  /** On an error and on retries of it: what its message says to change (`hints.ts`); absent when it names nothing. */
  hint?: ErrorHint;
  /** Set on `error_burst`, newest first. */
  incidents?: readonly ErrorIncident[];
  /** What it is shown on (`evidence.ts`): set when the analysis required evidence and the issue had it. */
  evidence?: IssueEvidence;
  /** What the units with the issue have in common (`causes.ts`): set when the analysis required evidence, on the kinds a cause is searched for. */
  cause?: IssueCauseReading;
  /** How sure the cause is (`evidence.ts` `issueTier`): set when the analysis required evidence. */
  tier?: IssueTier;
}

/** A cause search as the page reads it: the accepted cause, if any, and the candidates that came closest without holding. */
export interface IssueCauseReading {
  cause: Cause | null;
  /** At most five. */
  ruledOut: readonly TestedCause[];
  /** What else the search counted, for the words of the cause and of its fix (the tools a run's time goes to). */
  facts?: Readonly<Record<string, ProblemMetric>>;
}

/**
 * How sure an issue's cause is. `verified`: its fix was shipped and measured
 * as working. `supported`: the traces show it (the evidence check, and, on the
 * kinds a cause is searched for, the units with the issue and without it
 * differ on the cause in both halves of the window). `hypothesis`: read from
 * the rule alone; never shown as the cause, never given a fix.
 */
export type IssueTier = "verified" | "supported" | "hypothesis";

/** One session and what was found in it. */
export interface SessionProblems {
  sessionId: string;
  startedAt: number;
  endedAt: number;
  calls: number;
  errors: number;
  /** Starts whose end never came. */
  unfinishedCalls: number;
  toolMs: number;
  argsBytes: number;
  modelCalls: number;
  /** Measured from its model calls when it sent them, else estimated from its calls' arguments (4 bytes a token). */
  tokens: number;
  /** Null when the session sent no priced model call. */
  costUsd: number | null;
  /** Occurrences found in the session, an error counting once per cause and once per burst it was part of. */
  problems: number;
  kinds: readonly ProblemKind[];
}

export interface ProblemTotals {
  sessions: number;
  sessionsWithProblems: number;
  calls: number;
  errors: number;
  /** Errors whose message is a bare code. */
  noDetailErrors: number;
  unfinishedCalls: number;
  toolMs: number;
  /** Time the sessions waited on tools: calls running side by side counted once. */
  waitedMs: number;
  /** Tool time of the calls that failed. */
  failedMs: number;
  /** Null when no session sent a priced model call. */
  costUsd: number | null;
  /** All tokens of the window: measured where model calls were sent, else estimated from arguments. */
  tokens: number;
  /** Some session sent model calls with token counts. */
  tokensMeasured: boolean;
  /** Of the measured input tokens, those read from the provider's cache. */
  cachedTokens: number;
  /** Sessions that sent a priced model call. */
  pricedSessions: number;
}

/** Where one occurrence of an issue is: its session and when. Ids and times only. */
export interface IssueOccurrence {
  /** The issue's id, `<kind>:<subject>`. */
  problemId: string;
  sessionId: string;
  startAt: number;
  endAt: number;
}

/** One failed call: its tool and the error group it adds up to (`errorGroupId`), listed or not. */
export interface FailedCallAt {
  sessionId: string;
  at: number;
  toolId: string;
  errorGroup: string;
}

/** Where the listed issues happened, for a reader that places them (a task's issues). */
export interface IssueWhereabouts {
  /** Of the listed issues that are not about one error: those are read from `failedCalls`. */
  occurrences: readonly IssueOccurrence[];
  failedCalls: readonly FailedCallAt[];
}

export interface ProblemAnalysis {
  totals: ProblemTotals;
  problems: readonly Problem[];
  errors: readonly ErrorGroup[];
  sessions: readonly SessionProblems[];
  /** What each cause wastes, largest first (`waste.ts`): the few behind most of it. */
  waste: WasteReading;
  /** What the window's telemetry holds (`capabilities.ts`); absent on analyses built before it was read. */
  telemetry?: TelemetryCapabilities;
  /** What it lacks for the rules to judge it, with what to send. */
  gaps?: readonly TelemetryGap[];
  /** Issues not shown for want of evidence, by reason; set only when evidence is required. */
  withheld?: readonly WithheldCount[];
  /** Issues with evidence that are too small for a row (`importance.ts`), by kind; set only when evidence is required. */
  minor?: readonly MinorCount[];
  /** Tools left out of the rules that judge a tool's speed, with why (`waits.ts`); set only when the caller asks for it. */
  untimedTools?: readonly { toolId: string; reason: "delegates" | "waits" }[];
  /** Where every listed issue and failed call happened; set only when the caller asks for it. */
  whereabouts?: IssueWhereabouts;
  /**
   * Errors in enough sessions that are not listed: their text names no reason and the agent mostly
   * gets past them, or they are too small for a row. A reader that knows what they do to tasks can
   * list them. Set with `whereabouts`.
   */
  unlisted?: readonly Problem[];
}

export const MAX_EXAMPLES = 5;
export const MAX_SAMPLE_CHARS = 500;
