import { endingKindOf } from "./detect-ending";
import { callsByRun, cutOffReader } from "./detect-run";
import { detectInSession, toolMedians } from "./detect-session";
import { errorGroupId } from "./errors";
import { fingerprintError } from "./fingerprint";
import { DEFAULT_PROBLEM_THRESHOLDS, type ProblemThresholds } from "./thresholds";
import {
  type ErrorFingerprint,
  PROBLEM_KINDS,
  type ProblemKind,
  type SessionTimeline,
} from "./types";

/**
 * One issue inside one session: which of the session's events it is made of,
 * so the session page can mark them. The same rules as the window's reading
 * (the session detectors and the error grouping key), run over one timeline.
 * Pure.
 */

export interface SessionIssue {
  /** The issue's id: `<kind>:<subjectKey>`. */
  id: string;
  kind: ProblemKind;
  toolIds: readonly string[];
  /** Set on error kinds and on retries: the error the issue is about. */
  error?: ErrorFingerprint;
  /** Times it happened in the session: runs of a detector, or failed calls of an error. */
  occurrences: number;
  /** Every event of the issue in the session, in order: one per call or search. */
  eventIds: readonly string[];
}

/** An issue id read back into its kind and subject; null when it names no kind. */
export function parseProblemId(id: string): { kind: ProblemKind; subjectKey: string } | null {
  const cut = id.indexOf(":");
  if (cut <= 0) return null;
  const kind = PROBLEM_KINDS.find((value) => value === id.slice(0, cut));
  const subjectKey = id.slice(cut + 1);
  return kind && subjectKey ? { kind, subjectKey } : null;
}

export interface SessionIssueOptions {
  /**
   * Each tool's usual duration over the window, for the slow-call rule. Left
   * out, only this session's own calls say what is usual, which is rarely
   * enough calls to have a median: the limit alone then decides.
   */
  medians?: ReadonlyMap<string, number>;
  thresholds?: ProblemThresholds;
}

/**
 * The issue in this session, or null when none of the session's events belong
 * to it. An error issue marks every failed call of that tool and cause; for a
 * burst that is every such failure in the session too, since which of them
 * fell inside the burst takes the other sessions to say.
 */
export function findSessionIssue(
  timeline: SessionTimeline,
  id: string,
  options: SessionIssueOptions = {},
): SessionIssue | null {
  const parsed = parseProblemId(id);
  if (!parsed) return null;
  const { kind, subjectKey } = parsed;
  const t = options.thresholds ?? DEFAULT_PROBLEM_THRESHOLDS;

  if (kind === "error_group" || kind === "error_burst") {
    let error: ErrorFingerprint | undefined;
    const failed = timeline.calls.filter((call) => {
      if (call.outcome !== "error") return false;
      const fingerprint = fingerprintError(call.error);
      if (errorGroupId(call.toolId, fingerprint) !== subjectKey) return false;
      error ??= fingerprint;
      return true;
    });
    if (failed.length === 0) return null;
    return {
      id,
      kind,
      toolIds: [failed[0]!.toolId],
      ...(error ? { error } : {}),
      occurrences: failed.length,
      eventIds: failed.map((call) => call.eventId),
    };
  }

  // Found across sessions, read back in one: what of it this session holds (`sessionIssues`).
  if (kind === "never_works") return neverWorksInSession(timeline, id, subjectKey);
  if (kind === "run_no_answer") return noAnswerInSession(timeline, id);
  if (kind === "tool_pending" || kind === "empty_answer")
    return endingInSession(timeline, id, kind);

  const found = detectInSession(timeline, options.medians ?? toolMedians([timeline], t), t).filter(
    (instance) => instance.kind === kind && instance.subjectKey === subjectKey,
  );
  if (found.length === 0) return null;
  const first = found[0]!;
  return {
    id,
    kind,
    toolIds: first.toolIds,
    ...(first.error ? { error: first.error } : {}),
    occurrences: found.length,
    eventIds: [...new Set(found.flatMap((instance) => instance.eventIds ?? [instance.eventId]))],
  };
}

/**
 * A tool that never works, in one session: its failed calls there. The window's reading said the
 * tool fails every call in many sessions; one session can only show its own failures. Pure.
 */
function neverWorksInSession(
  timeline: SessionTimeline,
  id: string,
  toolId: string,
): SessionIssue | null {
  const failed = timeline.calls.filter(
    (call) => call.toolId === toolId && call.outcome === "error",
  );
  if (failed.length === 0) return null;
  const error = fingerprintError(failed[0]!.error);
  return {
    id,
    kind: "never_works",
    toolIds: [toolId],
    error,
    occurrences: failed.length,
    eventIds: failed.map((call) => call.eventId),
  };
}

/**
 * Runs that ended without an answer, in one session: its runs whose last model call was cut off,
 * read as the window reads them (by finish reasons, else by output tokens), and that did not end on
 * a failed call, which the error issues read. Each run's calls are its events. Pure.
 */
function noAnswerInSession(timeline: SessionTimeline, id: string): SessionIssue | null {
  const runs = [...callsByRun([timeline]).values()].filter((run) => run.models.length > 0);
  const cutOff = cutOffReader(runs.map((run) => run.models));
  if (!cutOff) return null;
  const silent = runs.filter(
    (run) =>
      !run.calls.some((call) => call.outcome === "error") &&
      !run.models.some((model) => model.failed === true) &&
      cutOff(run.models),
  );
  const eventIds = silent.flatMap((run) =>
    [...run.calls].sort((a, b) => a.at - b.at).map((call) => call.eventId),
  );
  // A run with no tool call has nothing to mark: the session page then shows the session whole.
  if (eventIds.length === 0) return null;
  return { id, kind: "run_no_answer", toolIds: [], occurrences: silent.length, eventIds };
}

/**
 * Runs that stopped before a tool they asked for, or ended on an empty answer,
 * in one session, read by the window's rules. Pure.
 */
function endingInSession(
  timeline: SessionTimeline,
  id: string,
  kind: "tool_pending" | "empty_answer",
): SessionIssue | null {
  const ended = [...callsByRun([timeline]).values()].filter(
    (run) =>
      !run.calls.some((call) => call.outcome === "error") &&
      !run.models.some((model) => model.failed === true) &&
      endingKindOf(run) === kind,
  );
  const eventIds = ended.flatMap((run) =>
    [...run.calls].sort((a, b) => a.at - b.at).map((call) => call.eventId),
  );
  // A run with no tool call has nothing to mark: the session page then shows the session whole.
  if (eventIds.length === 0) return null;
  return { id, kind, toolIds: [], occurrences: ended.length, eventIds };
}
