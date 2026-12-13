import { median } from "./baselines";
import { fingerprintError } from "./fingerprint";
import { chainedShare, fixedCallShare } from "./fixed-steps";
import { modelRunShare } from "./model-route";
import type { SessionTimeline, ToolCall } from "./types";

/**
 * How to read an issue's target number from timelines alone, so the same
 * number can be read again after a fix without the issue having to be detected
 * again: a detour, a harness gap or a change from one day on is found against
 * a control, and a few days after a fix there may be too little to find it,
 * which would read as "gone" whatever happened. Pure.
 */
export type TargetSpec =
  /** The share of a tool's finished calls that fail with one message. */
  | { read: "message_share"; toolId: string; errorKey: string }
  /** The share of a tool's finished calls that fail in one harness or agent. */
  | { read: "segment_failure_share"; toolId: string; segment: string }
  /** The share of a tool's finished calls that fail. */
  | { read: "failure_share"; toolId: string }
  /** The median time the session waits on a tool, in ms. */
  | { read: "waited_median"; toolId: string }
  /** The share of a tool's calls that fail when none of `steps` worked earlier in the session; its retries after a failure are left out. */
  | { read: "without_step_failure_share"; toolId: string; steps: readonly string[] }
  /** The share of runs that make one tool call, of this tool, with a model call before it and one after (`fixed-steps.ts`). */
  | { read: "fixed_call_share"; toolId: string }
  /** The share of runs where the tool is followed by `next` through exactly one model call (`fixed-steps.ts`). */
  | { read: "chained_share"; toolId: string; next: string }
  /** The share of runs whose model tokens are nearly all on one model (`model-route.ts`). */
  | { read: "model_run_share"; model: string };

export interface TargetReading {
  /** The number, in the target's unit. */
  value: number;
  /** The calls it was read from: too few, and it says nothing yet. */
  base: number;
}

const finished = (call: ToolCall): boolean => call.outcome !== "unfinished";

/** A tool's calls made before and after one of `steps` worked in the session, with their failures; retries after a failure are left out. */
export function stepFirstRates(
  timelines: readonly SessionTimeline[],
  toolId: string,
  steps: readonly string[],
): { withCalls: number; withFailures: number; withoutCalls: number; withoutFailures: number } {
  const out = { withCalls: 0, withFailures: 0, withoutCalls: 0, withoutFailures: 0 };
  const wanted = new Set(steps);
  for (const timeline of timelines) {
    let stepDone = false;
    let previousFailed = false;
    for (const call of timeline.calls) {
      if (wanted.has(call.toolId) && call.outcome === "ok") stepDone = true;
      if (call.toolId !== toolId || !finished(call)) continue;
      if (!previousFailed) {
        if (stepDone) {
          out.withCalls += 1;
          if (call.outcome === "error") out.withFailures += 1;
        } else {
          out.withoutCalls += 1;
          if (call.outcome === "error") out.withoutFailures += 1;
        }
      }
      previousFailed = call.outcome === "error";
    }
  }
  return out;
}

/** The target's number over these timelines; null when no call it could be read from is there. */
export function measureTarget(
  spec: TargetSpec,
  timelines: readonly SessionTimeline[],
): TargetReading | null {
  if (spec.read === "without_step_failure_share") {
    const rates = stepFirstRates(timelines, spec.toolId, spec.steps);
    return rates.withoutCalls > 0
      ? { value: rates.withoutFailures / rates.withoutCalls, base: rates.withoutCalls }
      : null;
  }
  if (spec.read === "model_run_share") return modelRunShare(timelines, spec.model);
  if (spec.read === "fixed_call_share") return fixedCallShare(timelines, spec.toolId);
  if (spec.read === "chained_share") return chainedShare(timelines, spec.toolId, spec.next);
  const calls = timelines.flatMap((timeline) =>
    timeline.calls.filter(
      (call) =>
        call.toolId === spec.toolId &&
        finished(call) &&
        (spec.read !== "segment_failure_share" || call.segment === spec.segment),
    ),
  );
  if (calls.length === 0) return null;
  if (spec.read === "waited_median") {
    const waited = calls.flatMap((call) => (call.waitedMs === null ? [] : [call.waitedMs]));
    const value = median(waited);
    return value === null ? null : { value, base: waited.length };
  }
  const failed = calls.filter(
    (call) =>
      call.outcome === "error" &&
      (spec.read !== "message_share" || fingerprintError(call.error).key === spec.errorKey),
  );
  return { value: failed.length / calls.length, base: calls.length };
}

const isString = (value: unknown): value is string => typeof value === "string" && value.length > 0;

/** A stored spec read back; null when it is not of a shape this build reads. */
export function parseTargetSpec(value: unknown): TargetSpec | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (raw.read === "model_run_share")
    return isString(raw.model) ? { read: "model_run_share", model: raw.model } : null;
  if (!isString(raw.toolId)) return null;
  switch (raw.read) {
    case "message_share":
      return isString(raw.errorKey)
        ? { read: "message_share", toolId: raw.toolId, errorKey: raw.errorKey }
        : null;
    case "segment_failure_share":
      return isString(raw.segment)
        ? { read: "segment_failure_share", toolId: raw.toolId, segment: raw.segment }
        : null;
    case "failure_share":
      return { read: "failure_share", toolId: raw.toolId };
    case "waited_median":
      return { read: "waited_median", toolId: raw.toolId };
    case "fixed_call_share":
      return { read: "fixed_call_share", toolId: raw.toolId };
    case "chained_share":
      return isString(raw.next)
        ? { read: "chained_share", toolId: raw.toolId, next: raw.next }
        : null;
    case "without_step_failure_share":
      return Array.isArray(raw.steps) && raw.steps.length > 0 && raw.steps.every(isString)
        ? { read: "without_step_failure_share", toolId: raw.toolId, steps: raw.steps }
        : null;
    default:
      return null;
  }
}
