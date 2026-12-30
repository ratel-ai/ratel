import type { ErrorClass, Problem } from "./types";

/**
 * Issues grouped by what they are about, so a list reads as work: the tool's
 * errors, what to take to whoever runs the tool's service, what makes runs slow, what costs money, where the agent is stuck
 * repeating itself without progress (confusion), where it does the same
 * thing over many items one call at a time (repeated work), and what is wrong with the tools themselves (the agent cannot find one,
 * asks for one that is not there, or may not use it). Each issue has one group, and may
 * name others it also touches (a retry run also costs time). Pure.
 */

export const PROBLEM_GROUPS = [
  "errors",
  "outages",
  "latency",
  "cost",
  "confusion",
  "repeated_work",
  "tools",
] as const;

export type ProblemGroup = (typeof PROBLEM_GROUPS)[number];

export const PROBLEM_GROUP_LABELS: Readonly<Record<ProblemGroup, string>> = {
  errors: "Errors",
  outages: "Outages",
  latency: "Latency",
  cost: "Cost",
  confusion: "Agent confusion",
  repeated_work: "Repeated work",
  tools: "Tool related",
};

/** What a group's issues are, in one line under its heading. */
export const PROBLEM_GROUP_MEANING: Readonly<Record<ProblemGroup, string>> = {
  errors: "Calls that fail: rejected, not found, over a limit, or with no reason given.",
  outages: "A tool's own service failed, timed out or throttled the agent.",
  latency: "Tools that became slower than they were.",
  cost: "Content sent again and again, which stays in the agent's context.",
  confusion: "The agent repeats itself without getting anywhere.",
  repeated_work: "The same work done more than once.",
  tools: "The agent can't find, name or use the tool it needs.",
};

/** Error classes that are the tool's service failing, not the agent's call. */
const SERVICE_CLASSES: ReadonlySet<ErrorClass> = new Set<ErrorClass>([
  "server",
  "timeout",
  "rate_limit",
]);
/** Error classes that are about the tool itself: missing, turned off, not the agent's to use, not connected, or the wrong one for the job. */
const TOOL_CLASSES: ReadonlySet<ErrorClass> = new Set<ErrorClass>([
  "tool_unavailable",
  "permission",
  "not_connected",
  "wrong_tool",
]);

type Grouped = Pick<Problem, "kind" | "error"> & Partial<Pick<Problem, "subjectKey">>;

/** The one group an issue is listed under. */
export function problemGroup({ kind, error, subjectKey }: Grouped): ProblemGroup {
  switch (kind) {
    case "error_group":
      if (error && SERVICE_CLASSES.has(error.errorClass)) return "outages";
      return error && TOOL_CLASSES.has(error.errorClass) ? "tools" : "errors";
    case "error_burst":
      return "outages";
    case "retry_while_failing":
      // Trying again what keeps failing is the agent stuck, unless the tool itself is missing or forbidden.
      return error && TOOL_CLASSES.has(error.errorClass) ? "tools" : "confusion";
    case "slow_call":
      return "latency";
    case "large_arguments":
      return "cost";
    case "call_circle":
      return "confusion";
    case "repeated_call":
      return "repeated_work";
    case "search_run":
    case "guessed_tool":
      return "tools";
    case "ended_on_failure":
      // The agent stopped at an error it could not get past: the same fix as the errors.
      return "errors";
    case "recovery_path":
      // The agent works its way past the error: what it fetched belongs in the error or the description.
      return "errors";
    case "segment_outlier":
      return "errors";
    case "change_point":
      // A tool that became slower is latency; one that started failing, an error.
      return subjectKey?.endsWith("|latency") ? "latency" : "errors";
    case "run_no_answer":
      // A run that ends with nothing is a failure, even with no error to show.
      return "errors";
    case "tool_pending":
    case "empty_answer":
      // The run ends OK and the person gets nothing.
      return "errors";
    case "answer_truncated":
      // A cut answer is a failure the user sees, with no error to show.
      return "errors";
    case "context_growth":
      // Every step re-reads what came before: tokens paid again.
      return "cost";
    case "hidden_error":
      // A failure counted as a success.
      return "errors";
    case "fixed_call":
    case "chained_calls":
      // A model call that decides nothing: tokens and time paid for no choice.
      return "cost";
    case "never_works":
      // The tool itself is broken for this agent.
      return "tools";
    case "time_limit_cut":
      // Time runs out before the work does.
      return "latency";
    case "costlier_model":
      // The same task, done no worse for less.
      return "cost";
  }
}

/** Other groups an issue also touches, shown beside it; never its own group. */
export function problemAlso({ kind }: Grouped): readonly ProblemGroup[] {
  switch (kind) {
    case "retry_while_failing":
      return ["errors", "latency"];
    case "repeated_call":
      return ["cost"];
    case "large_arguments":
      return ["latency"];
    case "recovery_path":
      return ["latency", "cost"];
    case "run_no_answer":
      return ["latency"];
    case "context_growth":
      return ["latency"];
    default:
      return [];
  }
}
