import { fingerprintError } from "./fingerprint";
import type { SessionTimeline } from "./types";

/**
 * What a project's telemetry holds, read from the window's own timelines:
 * whether failures carry a reason, whether calls carry their arguments' hash,
 * and whether model calls are sent one per step or one per run. Rules that
 * need something the project does not send must not run on it (a guess is
 * worse than nothing), and what is missing is told to the customer as a gap
 * with the attribute to send. Pure.
 */

export interface TelemetryCapabilities {
  calls: number;
  failures: number;
  /** Failures whose message says something beyond a bare code; null without failures. */
  errorTextShare: number | null;
  /** Calls that carry a hash of their arguments (the same hash is the same arguments). */
  argHashShare: number;
  /** Calls that carry their arguments' size. */
  argSizeShare: number;
  modelCalls: number;
  /** Model calls per tool call: about one per step when each step is sent, far below when one span covers a run. */
  modelCallsPerCall: number | null;
  /** Model calls that say how they ended (a finish reason). Absent on readings made before it was read. */
  finishReasonShare?: number;
  /** Model calls that report their output tokens. Absent on readings made before it was read. */
  outputUsageShare?: number;
  /** Calls that name the harness or agent they ran in, so a tool can be compared across them. Absent on readings made before it was read. */
  segmentShare?: number;
  /** Whether the project's tool catalog is known, so a tool of its own can be told from one it does not own. Absent when not asked. */
  catalogKnown?: boolean;
}

/** Model calls per tool call at or above this: one model span per step. */
export const PER_STEP_MODEL_CALLS = 0.5;
/** A project whose failures carry a reason this often sends reasons: a tool that never does is the tool's doing. */
export const ERROR_TEXT_SENT = 0.2;
const MIN_FAILURES = 20;
const MIN_CALLS = 100;

export function telemetryCapabilities(
  timelines: readonly SessionTimeline[],
): TelemetryCapabilities {
  let calls = 0;
  let failures = 0;
  let withText = 0;
  let hashed = 0;
  let sized = 0;
  let modelCalls = 0;
  let segmented = 0;
  let withReason = 0;
  let withOutput = 0;
  for (const timeline of timelines) {
    modelCalls += timeline.modelCalls.length;
    for (const call of timeline.modelCalls) {
      if ((call.finishReason?.trim() ?? "") !== "") withReason += 1;
      if (call.outputReported !== false) withOutput += 1;
    }
    for (const call of timeline.calls) {
      calls += 1;
      if (call.argsExact) hashed += 1;
      if (call.argsBytes !== null) sized += 1;
      if (call.segment) segmented += 1;
      if (call.outcome !== "error") continue;
      failures += 1;
      if (!fingerprintError(call.error).noDetail) withText += 1;
    }
  }
  return {
    calls,
    failures,
    errorTextShare: failures === 0 ? null : withText / failures,
    argHashShare: calls === 0 ? 0 : hashed / calls,
    argSizeShare: calls === 0 ? 0 : sized / calls,
    modelCalls,
    modelCallsPerCall: calls === 0 ? null : modelCalls / calls,
    ...(modelCalls === 0
      ? {}
      : { finishReasonShare: withReason / modelCalls, outputUsageShare: withOutput / modelCalls }),
    segmentShare: calls === 0 ? 0 : segmented / calls,
  };
}

/** Whether the project's failures carry reasons at all: when they don't, a bare code is the telemetry's, not the tool's. */
export function sendsErrorText(c: TelemetryCapabilities): boolean {
  return c.errorTextShare !== null && c.errorTextShare >= ERROR_TEXT_SENT;
}

/** Whether calls carry an argument hash, so a repeat of the same arguments can be told from new work. */
export function sendsArgumentHashes(c: TelemetryCapabilities): boolean {
  return c.argHashShare > 0;
}

/** Whether model calls are sent one per step, so tokens can be tied to the step that spent them. */
export function sendsModelCallsPerStep(c: TelemetryCapabilities): boolean {
  return c.modelCallsPerCall !== null && c.modelCallsPerCall >= PER_STEP_MODEL_CALLS;
}

export const TELEMETRY_GAPS = [
  "error_text",
  "argument_hashes",
  "model_calls_per_step",
  "model_calls",
  "finish_reasons",
  "output_usage",
  "segments",
  "tool_catalog",
] as const;
export type TelemetryGapKey = (typeof TELEMETRY_GAPS)[number];

/** Something the project does not send, what it hides, and what to send. */
export interface TelemetryGap {
  key: TelemetryGapKey;
  /** What is missing, with its number. */
  missing: string;
  /** What cannot be found without it. */
  hides: string;
  /** What to send: the attribute, as OpenTelemetry names it, or the SDK's field. */
  send: string;
}

const percent = (share: number): string => `${Math.round(share * 100)}%`;

/** What the window's telemetry lacks for the rules to judge it, most useful first. */
export function telemetryGaps(c: TelemetryCapabilities): TelemetryGap[] {
  const gaps: TelemetryGap[] = [];
  if (c.failures >= MIN_FAILURES && !sendsErrorText(c)) {
    gaps.push({
      key: "error_text",
      missing: `${percent(c.errorTextShare ?? 0)} of ${c.failures.toLocaleString("en-US")} failed calls carry a reason; the rest carry only a code.`,
      hides:
        "Why a tool failed: which argument, which rule, which missing account. Without it no error can be told from another, and no fix can be named.",
      send: "A class with each failed call, as the span's `error.type` (validation, not_found, denied, timeout, rate_limited…). One generic class for every failure says nothing; the message itself is not needed (SDK: the `error` field of `invoke_error`).",
    });
  }
  if (c.calls >= MIN_CALLS && !sendsArgumentHashes(c)) {
    gaps.push({
      key: "argument_hashes",
      missing: `None of ${c.calls.toLocaleString("en-US")} tool calls carries a hash of its arguments.`,
      hides:
        "Whether a call repeats one already made: repeated work can't be told from new work, so it is not reported at all.",
      send: "A hash of each call's arguments as a span attribute (SDK: `arg_hash`). The arguments themselves are not needed.",
    });
  }
  if (c.modelCalls === 0 && c.calls >= MIN_CALLS) {
    gaps.push({
      key: "model_calls",
      missing: "No model calls are sent, only tool calls.",
      hides:
        "What the agent spends: tokens and cost per run, and how much of it goes to wasted steps.",
      send: "One span per model call, with `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens` and `gen_ai.request.model`.",
    });
  } else if (c.modelCalls > 0 && c.calls >= MIN_CALLS && !sendsModelCallsPerStep(c)) {
    gaps.push({
      key: "model_calls_per_step",
      missing: `${c.modelCalls.toLocaleString("en-US")} model calls for ${c.calls.toLocaleString("en-US")} tool calls: one model span covers many steps.`,
      hides:
        "Which steps spend the tokens: cost can be read per run, not tied to a failed or repeated call.",
      send: "One span per model round trip instead of one per run, each with its token counts.",
    });
  }
  if (c.modelCalls >= MIN_CALLS && c.finishReasonShare === 0) {
    gaps.push({
      key: "finish_reasons",
      missing: `None of ${c.modelCalls.toLocaleString("en-US")} model calls says how it ended.`,
      hides:
        "Whether a run stopped before a tool it asked for, ended on an empty answer, or had its answer cut at the output limit: none of these is counted, so their absence says nothing.",
      send: "The finish reason of each model call: `gen_ai.response.finish_reasons`.",
    });
  }
  if (c.modelCalls >= MIN_CALLS && c.outputUsageShare === 0) {
    gaps.push({
      key: "output_usage",
      missing: `None of ${c.modelCalls.toLocaleString("en-US")} model calls reports its output tokens.`,
      hides:
        "Whether a run ended on an empty answer: it is not counted, so its absence says nothing.",
      send: "The output tokens of each model call: `gen_ai.usage.output_tokens`, and `gen_ai.usage.reasoning.output_tokens` where the model reasons.",
    });
  }
  if (c.segmentShare !== undefined && c.segmentShare === 0 && c.calls >= MIN_CALLS) {
    gaps.push({
      key: "segments",
      missing: "No call says which agent it ran in.",
      hides:
        "Whether a tool fails only on one agent: its calls can only be compared with themselves over time.",
      send: "The agent's name on the agent span the tool calls run under: `gen_ai.agent.name`. A different name per agent lets them be compared.",
    });
  }
  if (c.catalogKnown === false && c.calls >= MIN_CALLS) {
    gaps.push({
      key: "tool_catalog",
      missing: "The project has not sent its tool catalog.",
      hides:
        "Which tools are the project's own and which come with the agent itself: a fix to a tool is only worth naming where the tool can be changed.",
      send: "The catalog of the agent's own tools (SDK: register the tools; MCP: the server's tools/list).",
    });
  }
  return gaps;
}
