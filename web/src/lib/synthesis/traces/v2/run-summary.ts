/**
 * A run told as a conversation (the run Panel and the full trace): what was
 * asked, each step the agent took in order with how long it took, what it
 * answered, and what it cost. Built from the spans, so it works whether or not
 * the customer captures message content; without content the steps still read
 * in order. OTLP ingest keeps content out of the spans, so the caller can pass
 * the trace's `events.payload` content, read when the spans carry none.
 */

import { isInvokeSpan } from "@/lib/ingest/otlp/agent-run-span";
import { buildTraceContentView, preferSpanContent } from "@/lib/ingest/otlp/content-view";
import { promptOf } from "@/lib/ingest/otlp/prompt-text";
import { reportedOutcomeOf } from "@/lib/ingest/otlp/reported-outcome";
import type { AttrMap } from "@/lib/ingest/otlp/types";
import {
  type ModelCallEnding,
  modelCallCutOff,
} from "@/lib/readings/trace-signals/signals/otel-facts";
import {
  rootFailed as rootSaysFailed,
  runStatusOf,
} from "@/lib/readings/trace-signals/signals/run-outcome";
import type { PayloadContent } from "@/lib/synthesis/traces/payload-content";
import { type MissingParent, missingParentOf, topAgentSpan } from "@/lib/synthesis/traces/top-span";
import { isUnpricedCall } from "./cost-label";
import type { RunStatus } from "./runs";
import { STEP_KIND_LABEL, type StepKind, stepKind, stepTitle, stringAttribute } from "./span-kind";

/** The span fields a run summary reads: a subset of both `OtelSpan` and `TraceSpanView`. */
export interface RunSpan {
  spanId: string;
  parentSpanId: string | null;
  name: string;
  spanClass: string;
  operationName: string | null;
  model: string | null;
  startedAt: Date | string;
  endedAt: Date | string;
  durationMs: number;
  statusCode: number;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: string | number | null;
  searchQuery: string | null;
  searchTarget: string | null;
  searchHitCount: number | null;
  attributes: Readonly<Record<string, unknown>>;
}

export interface RunStep {
  id: string;
  kind: StepKind;
  /** "Model call", "Tool call", "Search", "Decision", "Agent step", "Step". */
  label: string;
  /** The model, the tool, the query or the agent. */
  title: string;
  /** One quiet line: "1,240 tokens", "5 results". */
  detail: string | null;
  /** Start, relative to the run's first span. */
  offsetMs: number;
  durationMs: number;
  failed: boolean;
  /** The span's `error.type`, when it reported one. */
  errorType: string | null;
}

export interface RunTotals {
  durationMs: number;
  spanCount: number;
  inputTokens: number;
  outputTokens: number;
  tokens: number;
  costUsd: number;
  /** Model calls with tokens and no cost: their model has no price (RC-482). */
  unpricedCalls?: number;
  failedSpans: number;
}

export interface RunSummary {
  /** Incomplete while the run's top-level span has not arrived (it ends, and is sent, last). */
  status: RunStatus;
  /** The first span's start, ISO. */
  startedAt: string;
  /** The ask when captured, else the root span's name in plain words. */
  title: string;
  ask: string | null;
  answer: string | null;
  /**
   * Why there is no answer, when the run gave none though its messages hold an earlier reply
   * (RP-1799): "aborted", its last model call was cut off. Absent otherwise.
   */
  answerMissing?: { reason: "aborted" };
  contentCaptured: boolean;
  steps: RunStep[];
  /** Steps past the cap; the full trace shows them. */
  hiddenStepCount: number;
  /** The root span failed with this error type (no step carries it). */
  runError: string | null;
  /** The parent span that was not received; absent when the run's top-level span arrived. */
  missingParent?: MissingParent;
  totals: RunTotals;
}

/** Steps a Panel lists before pointing at the full trace. */
export const MAX_SUMMARY_STEPS = 100;
/** The ask and the answer are previews; the Conversation tab has the rest. */
export const MAX_SUMMARY_TEXT = 600;

const STEP_KINDS: ReadonlySet<StepKind> = new Set(["model", "tool", "search", "decision"]);

export interface RunSummaryOptions {
  /** The `unifiedRunStatus` switch: the status follows the shared failed-run rule ({@link summaryStatus}). */
  unifiedRunStatus?: boolean;
  /** The `missingParentRuns` switch: the agent's own span ends a run whose parent was not received. */
  missingParentRuns?: boolean;
}

export function buildRunSummary(
  spans: readonly RunSpan[],
  maxSteps = MAX_SUMMARY_STEPS,
  payload: PayloadContent | null = null,
  options: RunSummaryOptions = {},
): RunSummary {
  const ordered = [...spans].sort(compareSpans);
  const topLevel =
    ordered.find((span) => span.parentSpanId === null) ??
    (options.missingParentRuns ? topAgentSpan(ordered) : undefined);
  const missingParent = missingParentOf(ordered);
  const root = topLevel ?? ordered[0];
  const startMs = ordered.reduce(
    (min, span) => Math.min(min, time(span.startedAt)),
    Number.POSITIVE_INFINITY,
  );
  const endMs = ordered.reduce(
    (max, span) =>
      Math.max(max, time(span.endedAt), time(span.startedAt) + finite(span.durationMs)),
    Number.NEGATIVE_INFINITY,
  );
  const allSteps = ordered.flatMap((span): RunStep[] => {
    const kind = stepKind(span);
    const failed = span.statusCode === 2;
    // Model calls, tool calls, searches and decisions are the story. Anything else shows
    // up only when it failed, and the root's failure is the run's own.
    if (!STEP_KINDS.has(kind) && (!failed || span === root)) return [];
    return [
      {
        id: span.spanId,
        kind,
        label: STEP_KIND_LABEL[kind],
        title: stepTitle(span),
        detail: stepDetail(kind, span),
        offsetMs: Math.max(0, time(span.startedAt) - startMs),
        durationMs: finite(span.durationMs),
        failed,
        errorType: failed ? stringAttribute(span.attributes, "error.type") : null,
      },
    ];
  });
  const content = preferSpanContent(buildTraceContentView(ordered), payload?.view ?? null);
  const ask = runAsk(ordered) ?? payload?.ask ?? firstUserText(content.messages);
  // RP-1799: an aborted run gave no answer; its history's last reply is not one.
  const aborted = lastModelCallCutOff(ordered);
  const answer = aborted ? null : lastAssistantText(content.messages);
  const inputTokens = sum(ordered, (span) => span.inputTokens ?? 0);
  const outputTokens = sum(ordered, (span) => span.outputTokens ?? 0);
  const failedSpans = ordered.filter((span) => span.statusCode === 2).length;
  const rootFailed = root?.statusCode === 2;
  const stepFailed = allSteps.some((step) => step.failed);

  return {
    status: options.unifiedRunStatus
      ? summaryStatus(ordered, topLevel)
      : failedSpans > 0
        ? "failed"
        : topLevel
          ? "completed"
          : "incomplete",
    startedAt: Number.isFinite(startMs)
      ? new Date(startMs).toISOString()
      : new Date(0).toISOString(),
    title: preview(ask) ?? (root ? stepTitle(root) : "Run"),
    ask: preview(ask),
    answer: preview(answer),
    ...(aborted ? { answerMissing: { reason: "aborted" as const } } : {}),
    contentCaptured: content.contentCaptured || ask !== null,
    steps: allSteps.slice(0, maxSteps),
    hiddenStepCount: Math.max(0, allSteps.length - maxSteps),
    runError:
      rootFailed && !stepFailed
        ? (stringAttribute(root.attributes, "error.type") ?? "Failed")
        : null,
    ...(missingParent ? { missingParent } : {}),
    totals: {
      durationMs:
        Number.isFinite(startMs) && Number.isFinite(endMs) ? Math.max(0, endMs - startMs) : 0,
      spanCount: ordered.length,
      inputTokens,
      outputTokens,
      tokens: inputTokens + outputTokens,
      costUsd: sum(ordered, (span) => toNumber(span.costUsd)),
      unpricedCalls: ordered.filter(isUnpricedCall).length,
      failedSpans,
    },
  };
}

/**
 * The run's status by the shared failed-run rule (`runStatusOf`, RP-1797): its root span failed
 * (status, `ratel.run.outcome` or a reported failure) or its last model call failed. A step the
 * agent recovered from does not fail it. A cut-off is not read here, as on the Runs list: a run
 * that is neither failed nor incomplete reads completed.
 */
export function summaryStatus(
  ordered: readonly RunSpan[],
  topLevel: RunSpan | undefined,
): RunStatus {
  const root = topLevel ?? ordered[0];
  const lastModelCall = ordered.filter((span) => span.spanClass === "llm_call").at(-1);
  const end = runStatusOf({
    hasRoot: topLevel !== undefined,
    rootFailed: root
      ? rootSaysFailed(root.statusCode, stringAttribute(root.attributes, "ratel.run.outcome"))
      : false,
    reported: root ? reportedOutcomeOf(root) : null,
    lastModelCallFailed: lastModelCall?.statusCode === 2,
    lastModelCallCutOff: false,
  });
  return end === "failed" || end === "incomplete" ? end : "completed";
}

/**
 * Whether the run's last model call was cut off (`modelCallCutOff`, the rule Agent health reads):
 * its finish reason names an abort, or it reports neither a finish reason nor output while an
 * earlier call of the run reported both.
 */
export function lastModelCallCutOff(ordered: readonly RunSpan[]): boolean {
  const calls = ordered.filter((span) => span.spanClass === "llm_call");
  const last = calls.at(-1);
  if (!last) return false;
  const ending = (span: RunSpan): ModelCallEnding => ({
    finishReason: finishReasonOf(span),
    outputTokens: span.outputTokens,
    failed: span.statusCode === 2,
  });
  const reportsEndings = calls.slice(0, -1).some((span) => {
    const call = ending(span);
    return !call.failed && (call.finishReason ?? "") !== "" && (call.outputTokens ?? 0) > 0;
  });
  return modelCallCutOff(ending(last), reportsEndings);
}

/**
 * What the person asked: the last user message going into the run's first
 * model call (earlier messages are history), else the root span's own prompt.
 * An agent or workflow root's own ask (`invoke_*`) comes first (RC-740): there the model calls'
 * prompts are the agent's work, not the ask. Null when content isn't captured.
 */
export function runAsk(
  spans: readonly Pick<
    RunSpan,
    "spanClass" | "parentSpanId" | "startedAt" | "spanId" | "attributes"
  >[],
): string | null {
  const ordered = [...spans].sort(compareSpans);
  const firstModelCall = ordered.find((span) => span.spanClass === "llm_call");
  const root = ordered.find((span) => span.parentSpanId === null);
  const order =
    root && isInvokeSpan(root.attributes) ? [root, firstModelCall] : [firstModelCall, root];
  for (const span of order) {
    if (!span) continue;
    const prompt = promptOf(span.attributes as AttrMap);
    if (prompt?.trim()) return prompt.trim();
  }
  return null;
}

/** A one-line preview, cut at a word near the limit. */
export function preview(text: string | null, limit = MAX_SUMMARY_TEXT): string | null {
  if (!text) return null;
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return null;
  if (clean.length <= limit) return clean;
  const cut = clean.slice(0, limit);
  const space = cut.lastIndexOf(" ");
  return `${(space > limit * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

function stepDetail(kind: StepKind, span: RunSpan): string | null {
  if (kind === "model") {
    const tokens = (span.inputTokens ?? 0) + (span.outputTokens ?? 0);
    return tokens > 0 ? `${tokens.toLocaleString("en-US")}\u00a0tokens` : null;
  }
  if (kind === "search" && span.searchHitCount !== null && span.searchHitCount !== undefined) {
    const noun = span.searchHitCount === 1 ? "result" : "results";
    return `${span.searchHitCount.toLocaleString("en-US")} ${noun}`;
  }
  return null;
}

function firstUserText(messages: readonly { role: string; text: string }[]): string | null {
  return messages.find((message) => message.role === "user" && message.text.trim())?.text ?? null;
}

function lastAssistantText(messages: readonly { role: string; text: string }[]): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role === "assistant" && message.text.trim()) return message.text;
  }
  return null;
}

function compareSpans(
  left: Pick<RunSpan, "startedAt" | "spanId">,
  right: Pick<RunSpan, "startedAt" | "spanId">,
): number {
  const difference = time(left.startedAt) - time(right.startedAt);
  if (difference !== 0) return difference;
  return left.spanId < right.spanId ? -1 : left.spanId > right.spanId ? 1 : 0;
}

function time(value: Date | string): number {
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

function finite(value: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

function toNumber(value: string | number | null): number {
  if (value === null) return 0;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function sum<T>(items: readonly T[], select: (item: T) => number): number {
  return items.reduce((total, item) => total + select(item), 0);
}

/** The span's first finish reason (`gen_ai.response.finish_reasons`), trimmed; null when none. */
function finishReasonOf(span: RunSpan): string | null {
  const raw = span.attributes["gen_ai.response.finish_reasons"];
  const first = Array.isArray(raw) ? raw[0] : raw;
  const text = typeof first === "string" ? first.trim() : "";
  return text === "" ? null : text;
}
