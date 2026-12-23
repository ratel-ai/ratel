import type {
  ErrorClass,
  ErrorFingerprint,
  Problem,
  ProblemKind,
  ProblemMetric,
  ProblemSeverity,
} from "./types";

/**
 * The words of Agent health's Session issues (DESIGN.md calls a problem an
 * issue): what each kind is called, what one issue says in a sentence of
 * numbers, and what to change in another. Pure, so the page, the tests and any
 * other surface say the same thing.
 */

export const PROBLEM_KIND_LABELS: Readonly<Record<ProblemKind, string>> = {
  error_group: "Error",
  error_burst: "Outage",
  retry_while_failing: "Retry loop",
  repeated_call: "Repeated call",
  call_circle: "Loop",
  slow_call: "Slow call",
  large_arguments: "Large input",
  search_run: "Repeated search",
  guessed_tool: "Unknown tool name",
  ended_on_failure: "Stopped on an error",
  recovery_path: "Extra steps after an error",
  segment_outlier: "Fails more on one agent",
  change_point: "Got worse",
  run_no_answer: "Ended without an answer",
  answer_truncated: "Answer cut at the output limit",
  context_growth: "Context keeps growing",
  hidden_error: "Error hidden in an OK result",
  fixed_call: "Model used for one fixed call",
  chained_calls: "Two calls with a fixed step between",
  costlier_model: "A cheaper model does the same task",
  never_works: "Tool never works",
  time_limit_cut: "Runs cut at a time limit",
  tool_pending: "Stopped before a tool ran",
  empty_answer: "Ended on an empty answer",
};

/** Errors that are named for what they are, in place of "Error". */
const ERROR_CLASS_KIND_LABELS: Readonly<Partial<Record<ErrorClass, string>>> = {
  not_connected: "Account not connected",
  wrong_tool: "Wrong tool for the job",
};

/** What an issue is called: its kind, or what is particular to it: an error's class ("Account not connected"), the agent a tool fails more on, what got worse. */
export function problemLabel({
  kind,
  error,
  metrics,
}: Pick<Problem, "kind" | "error"> & Partial<Pick<Problem, "metrics">>): string {
  if (kind === "segment_outlier" && typeof metrics?.segment === "string")
    return `Fails more on ${metrics.segment}`;
  if (kind === "change_point" && metrics?.measure)
    return metrics.measure === "latency" ? "Became slower" : "Errors increased";
  return (
    (kind === "error_group" && error ? ERROR_CLASS_KIND_LABELS[error.errorClass] : undefined) ??
    PROBLEM_KIND_LABELS[kind]
  );
}

/** What a kind means, for a filter's tooltip and the panel. */
export const PROBLEM_KIND_MEANING: Readonly<Record<ProblemKind, string>> = {
  error_group: "A tool failing with one message, added up over every session.",
  error_burst: "The same error in several sessions within minutes.",
  retry_while_failing: "A tool called again and again while it keeps failing.",
  repeated_call: "One tool called many times in a row.",
  call_circle: "The same two or three tools run in the same order, over and over.",
  slow_call: "Calls that took far longer than the tool usually takes, or longer than the limit.",
  large_arguments: "Calls whose arguments are very large.",
  search_run: "Several tool searches in a row with no call between them.",
  guessed_tool: "The agent asked for a tool by a name it does not have.",
  ended_on_failure: "The session's last call failed, and the agent stopped there.",
  recovery_path:
    "A tool fails, the agent runs the same other tools, and the call then works: far more often than after the tool works.",
  segment_outlier: "A tool fails far more often on one agent than on the others of the project.",
  change_point:
    "From one day on, a tool fails far more often, or the session waits on it far longer, than before.",
  run_no_answer:
    "Runs whose last model call was cut off before the model answered, with no error to say so.",
  answer_truncated:
    "Model calls that stopped because they reached their output limit: the answer is cut.",
  context_growth:
    "Runs whose model calls send more input at almost every step, until the last sends several times what the first did.",
  hidden_error:
    "Calls that reported success while their result opens with an error, and that the agent did not try again.",
  fixed_call:
    "Runs that make exactly one tool call, always the same tool, with a model call before it and one after.",
  chained_calls:
    "After one tool works, the next call is almost always the same second tool, with one model call between them and nothing else.",
  costlier_model:
    "A task that runs on two models, where the runs on the cheaper one cost a fifth less or more and end no worse: as few fail or end without an answer, with no more tool errors and no more model calls.",
  never_works:
    "A tool whose every finished call failed, in several sessions: nothing it was called for got done.",
  time_limit_cut:
    "Runs that stop at the same length, far over the usual run, while still working: a time limit ends them, not the work.",
  tool_pending:
    "Runs whose last model call asked for a tool that never started: the run ended first, with no answer and no error.",
  empty_answer:
    "Runs whose last model call ended normally but returned no visible text, so the person got nothing.",
};

export const ERROR_CLASS_LABELS: Readonly<Record<ErrorClass, string>> = {
  validation: "Rejected arguments",
  not_found: "Not found",
  permission: "Not allowed",
  rate_limit: "Rate limited",
  timeout: "Timed out",
  server: "Tool's service failed",
  limit: "Over a limit",
  tool_unavailable: "Tool not found",
  not_connected: "Account not connected",
  wrong_tool: "Wrong tool for the job",
  other: "Other",
};

/** What an error kind means, in a sentence: the line under an error in a list. */
export const ERROR_CLASS_MEANING: Readonly<Record<ErrorClass, string>> = {
  validation: "The tool turned down the arguments.",
  not_found: "Something the call named does not exist.",
  permission: "The agent is not allowed to do this.",
  rate_limit: "The tool is throttling the agent.",
  timeout: "The tool's service did not answer in time.",
  server: "The tool's service failed by itself.",
  limit: "The call went over a limit.",
  tool_unavailable: "The tool is not there, or is turned off.",
  not_connected: "The call needs an account or a login that is not connected.",
  wrong_tool: "The error names the tool to use in its place.",
  other: "The message does not say what kind of failure it is.",
};

/** An error with what happened around its failed calls, as an error group or an error issue carries them. */
export interface ErrorReading {
  error: ErrorFingerprint;
  /** Failed calls. */
  count: number;
  /** Failed calls turned down before the tool did any work. Absent on issues stored before it was counted. */
  fastRejected?: number;
}

/**
 * The line under an error in a list. An error with a message says what kind it
 * is; a bare code says what its timing still shows: turned down at once means
 * the arguments were checked and rejected before anything ran.
 */
export function errorExplanation({ error, count: failed, fastRejected }: ErrorReading): string {
  if (!error.noDetail) return ERROR_CLASS_MEANING[error.errorClass];
  if (fastRejected === undefined || failed === 0) return "No reason given with the error.";
  if (fastRejected * 2 >= failed) {
    const share = fastRejected === failed ? "All" : `${count(fastRejected)} of ${count(failed)}`;
    return `No reason given. ${share} rejected at once, before any work: the arguments were wrong.`;
  }
  return "No reason given. The tool was working when it failed: the arguments passed its checks.";
}

/** What the agent did after the error, as counts: the next try worked, failed again, it went on to other tools, or the session ended. */
export interface AfterError {
  recovered: number;
  failedAgain: number;
  movedOn: number;
  endedSession: number;
}

/** What the agent did after the error, as labelled counts in the order they read best; parts with none are left out. */
export function afterErrorParts({
  recovered,
  failedAgain,
  movedOn,
  endedSession,
}: AfterError): { label: string; count: number }[] {
  return [
    { label: "Tried again and it worked", count: recovered },
    { label: "Tried again and it failed again", count: failedAgain },
    { label: "Went on to other tools", count: movedOn },
    { label: "Ended the session", count: endedSession },
  ].filter((part) => part.count > 0);
}

/** An error issue's reading, from its metrics; null when the issue is not about one error. */
export function issueErrorReading({
  kind,
  error,
  calls,
  metrics,
}: Pick<Problem, "kind" | "error" | "calls" | "metrics">): ErrorReading | null {
  if (!error) return null;
  // A burst's failed calls are some of its error's: the timing count is the whole error's, so it is only read on the error itself.
  return {
    error,
    count: calls,
    ...(kind === "error_group" && typeof metrics.fastRejected === "number"
      ? { fastRejected: metrics.fastRejected }
      : {}),
  };
}

/** What the agent did after an error issue's failures; null when the issue does not carry the counts. */
export function issueAfterError({
  kind,
  metrics,
}: Pick<Problem, "kind" | "metrics">): AfterError | null {
  if (
    kind !== "error_group" ||
    typeof metrics.failedAgain !== "number" ||
    typeof metrics.movedOn !== "number"
  )
    return null;
  return {
    recovered: num(metrics.recovered),
    failedAgain: metrics.failedAgain,
    movedOn: metrics.movedOn,
    endedSession: num(metrics.endedSession),
  };
}

export const SEVERITY_LABELS: Readonly<Record<ProblemSeverity, string>> = {
  high: "High",
  medium: "Medium",
  low: "Low",
};

const NO_DETAIL_ADVICE =
  "Return the reason with the error (which argument, which rule): a bare code tells neither the agent nor you what to change.";

const CLASS_ADVICE: Readonly<Record<ErrorClass, string>> = {
  validation:
    "Put the rule the message names into the tool's description or input schema, so the first call is right.",
  not_found: "Have the agent look the id up first, or return what it can choose from.",
  permission: "Give the agent the access the call needs, or take the tool out of its catalog.",
  rate_limit: "Offer a batch call or raise the limit: the tool is throttling the agent.",
  timeout:
    "Check the tool's service at these times: it did not answer in time, and that is not the agent's doing.",
  server:
    "Check the tool's service at these times: it failed by itself, and that is not the agent's doing.",
  limit: "State the limit in the tool's description, so the agent stays under it.",
  tool_unavailable:
    "Add the tool the agent called, or the name it asks for as an alias, or take it out of what the agent is told it can use: it is not there or is turned off.",
  not_connected:
    "Have the user connect the account the message names, and say in the tool's description that it needs one, so the agent asks before it calls.",
  wrong_tool:
    "Say in this tool's description when to use the other tool, or have this tool do it itself: the agent only learns it from the error.",
  other: "Open a few of these sessions to see what the agent was doing when it failed.",
};

/** What to change about an error. */
export function errorAdvice(error: ErrorFingerprint): string {
  if (error.noDetail) return NO_DETAIL_ADVICE;
  if (error.errorClass === "wrong_tool" && error.suggestedTool) {
    return `Say in this tool's description when to use ${error.suggestedTool}, or have this tool do it itself: the agent only learns it from the error.`;
  }
  return CLASS_ADVICE[error.errorClass];
}

const num = (value: ProblemMetric | undefined): number => (typeof value === "number" ? value : 0);
const count = (n: number) => n.toLocaleString("en-US");
const plural = (n: number, one: string, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;

function duration(ms: number): string {
  if (ms < 1_000) return `${count(Math.round(ms))} ms`;
  if (ms < 60_000) return plural(Math.round(ms / 100) / 10, "second");
  return plural(Math.round(ms / 6_000) / 10, "minute");
}

const percent = (share: number): string => {
  const value = share * 100;
  return value > 0 && value < 1 ? `${Math.round(value * 10) / 10}%` : `${Math.round(value)}%`;
};
const dayOf = (at: number): string =>
  new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

function size(bytes: number): string {
  return bytes >= 1_000_000
    ? `${count(Math.round(bytes / 100_000) / 10)} MB`
    : `${count(Math.round(bytes / 1_000))} KB`;
}

/** A task in words: by the tools most of its runs call, where it has any. */
export function taskWords(m: Readonly<Record<string, ProblemMetric>>): string {
  return typeof m.taskTools === "string" && m.taskTools.length > 0
    ? `the task that calls ${m.taskTools}`
    : "one task";
}

/** The two models of a "cheaper model" issue, by name where the issue carries them. */
export function routeModels(m: Readonly<Record<string, ProblemMetric>>): {
  model: string;
  cheaper: string;
} {
  const name = (value: ProblemMetric | undefined, fallback: string) =>
    typeof value === "string" && value.length > 0 ? value : fallback;
  return {
    model: name(m.model, "the costlier model"),
    cheaper: name(m.cheaperModel, "the cheaper model"),
  };
}

/** What one run costs: "$0.042", "$1.20". */
export function runCost(usd: number): string {
  return `$${usd >= 0.1 ? usd.toFixed(2) : usd >= 0.001 ? usd.toFixed(3) : usd.toFixed(4)}`;
}

/** What a model step costs at the median: "1,800 tokens and 2 seconds". */
function stepCost(m: Readonly<Record<string, ProblemMetric>>): string {
  const time = typeof m.stepMs === "number" && m.stepMs > 0 ? ` and ${duration(m.stepMs)}` : "";
  return `${count(num(m.stepTokens))} tokens${time} at the median`;
}

/** One issue in a sentence: what happened, in numbers. */
export function problemSummary(problem: Problem): string {
  const m = problem.metrics;
  switch (problem.kind) {
    case "error_group":
      return `Failed ${plural(problem.calls, "time")} in ${plural(problem.sessions, "session")}; the agent got past it ${plural(num(m.recovered), "time")}.`;
    case "error_burst":
      return `${plural(problem.occurrences, "burst")} of ${plural(problem.calls, "error")}, in up to ${plural(num(m.maxSessions), "session")} within minutes of each other.`;
    case "retry_while_failing":
      return `${plural(problem.occurrences, "run")} of up to ${count(num(m.maxFailures))} failures in a row in ${plural(problem.sessions, "session")}; ${count(num(m.recovered))} ended with a call that worked.`;
    case "repeated_call": {
      const parallel =
        num(m.parallel) > 0
          ? ` (${plural(num(m.parallel), "call")} made in parallel not counted)`
          : "";
      const runs = `${plural(problem.occurrences, "run")} of up to ${count(num(m.maxRun))} calls one after another in ${plural(problem.sessions, "session")}${parallel}`;
      if (num(m.duplicates) > 0)
        return `${runs}; ${plural(num(m.duplicates), "call")} sent arguments already sent.`;
      if (num(m.sameSize) > 0)
        return `${runs}; ${plural(num(m.sameSize), "call")} sent arguments of a size already sent.`;
      return `${runs}.`;
    }
    case "call_circle":
      return `Run in this order ${plural(num(m.repeats), "time")} in ${plural(problem.sessions, "session")}, up to ${count(num(m.maxRepeats))} times in a row.`;
    case "slow_call": {
      const usual =
        typeof m.maxTypicalMs === "number"
          ? `, where the tool usually takes ${duration(m.maxTypicalMs)}`
          : "";
      return `${plural(problem.calls, "slow call")} in ${plural(problem.sessions, "session")}; the longest took ${duration(num(m.maxMs))}${usual}.`;
    }
    case "large_arguments":
      return `${plural(problem.calls, "call")} with arguments of up to ${size(num(m.maxBytes))} in ${plural(problem.sessions, "session")}; ${plural(num(m.resent), "call")} sent them again in the same session.`;
    case "search_run":
      return `${plural(problem.calls, "search", "searches")} over ${plural(problem.occurrences, "run")} with no call between; ${plural(num(m.endedWithoutCall), "run")} ended without a call.`;
    case "ended_on_failure": {
      const bare =
        num(m.noDetail) > 0
          ? `; ${plural(num(m.noDetail), "time")} on an error with no reason`
          : "";
      return `${plural(problem.sessions, "session")} ended on a failed call of ${problem.toolIds[0] ?? "a tool"}${bare}.`;
    }
    case "guessed_tool": {
      const failed = num(m.failed) > 0 ? `, and failed ${plural(num(m.failed), "time")}` : "";
      return `Asked for ${String(m.requested)} ${plural(problem.calls, "time")}; ${problem.toolIds[0] ?? "another tool"} ran instead${failed}.`;
    }
    case "recovery_path": {
      const tool = problem.toolIds[0] ?? "A tool";
      const detour = problem.toolIds.slice(1).join(", then ");
      return `${tool} failed, then the agent ran ${detour} and it worked: ${plural(problem.occurrences, "time")} in ${plural(problem.sessions, "session")}, ${plural(num(m.detourCalls), "extra call")}.`;
    }
    case "segment_outlier":
      return `${problem.toolIds[0] ?? "The tool"} fails ${percent(num(m.rate))} of ${count(num(m.segmentCalls))} calls in ${String(m.segment)}, against ${percent(num(m.otherRate))} in ${String(m.otherSegments)}.`;
    case "change_point": {
      const tool = problem.toolIds[0] ?? "The tool";
      const since = dayOf(num(m.since));
      return m.measure === "latency"
        ? `Since ${since} the session waits ${duration(num(m.after))} on ${tool} at the median, against ${duration(num(m.before))} before.`
        : `Since ${since} ${tool} fails ${percent(num(m.after))} of ${count(num(m.afterCalls))} calls, against ${percent(num(m.before))} before.`;
    }
    case "run_no_answer": {
      const what = noAnswerDriver(m);
      const driver = what
        ? `; of runs ${what}, ${percent(num(m.driverRate))} end this way, against ${percent(num(m.otherRate))} of the others`
        : "";
      const limit =
        typeof m.limitMs === "number" ? `, ${count(num(m.atLimit))} at ${duration(m.limitMs)}` : "";
      return `${plural(problem.occurrences, "run")} of ${count(num(m.runs))} ended without an answer${limit}${driver}.`;
    }
    case "answer_truncated": {
      const limit =
        typeof m.outputLimit === "number"
          ? `; most stop at ${count(m.outputLimit)} output tokens`
          : "";
      return `${plural(num(m.truncatedCalls), "model call")} of ${count(num(m.modelCalls))} stopped at the output limit, in ${plural(problem.sessions, "session")}${limit}.`;
    }
    case "context_growth": {
      const tool =
        typeof m.growthTool === "string" ? `; ${m.growthTool} is called most while it grows` : "";
      return `${plural(problem.occurrences, "run")} of ${count(num(m.runs))} grow from ${count(num(m.medianFirstInput))} to ${count(num(m.medianLastInput))} input tokens at the median${tool}.`;
    }
    case "hidden_error":
      return `${plural(num(m.hiddenCalls), "call")} of ${problem.toolIds[0] ?? "a tool"} reported success while the result opened with an error, of ${count(num(m.capturedCalls))} whose result was captured; the agent went on after ${count(problem.occurrences)} of them.`;
    case "costlier_model":
      return `${plural(num(m.modelRuns), "run")} of ${taskWords(m)} ran on ${routeModels(m).model} at ${runCost(num(m.costPerRun))} a run; ${count(num(m.cheaperRuns))} ran on ${routeModels(m).cheaper} at ${runCost(num(m.cheaperCostPerRun))} a run, and ended no worse.`;
    case "fixed_call":
      return `${plural(num(m.fixedRuns), "run")} of ${count(num(m.runs))} make one tool call, of ${problem.toolIds[0] ?? "a tool"}, with a model call before it and one after; the call before it takes ${stepCost(m)}.`;
    case "chained_calls":
      return `After ${problem.toolIds[0] ?? "a tool"}, the next call is ${problem.toolIds[1] ?? "another tool"} in ${count(num(m.chainedCalls))} of ${count(num(m.firstCalls))} calls, with one model call between them; that call takes ${stepCost(m)}.`;
    case "never_works":
      return `${problem.toolIds[0] ?? "A tool"} failed all ${plural(num(m.failures) || problem.calls, "call")} in ${plural(problem.sessions, "session")}; ${plural(num(m.endedSessions), "session")} ended on it.`;
    case "time_limit_cut":
      return `${plural(num(m.cutRuns), "run")} of ${count(num(m.runs))} stopped at ${duration(num(m.limitMs))} while still working, where the median run takes ${duration(num(m.medianRunMs))}.`;
    case "tool_pending":
      return `${plural(problem.occurrences, "run")} of ${count(num(m.runs))} asked for a tool and stopped before it ran, with no answer.`;
    case "empty_answer": {
      const reasoning = num(m.reasoningOnlyRuns);
      return `${plural(problem.occurrences, "run")} of ${count(num(m.runs))} ended with no visible text${reasoning > 0 ? `; ${count(reasoning)} of them wrote only reasoning` : ""}.`;
    }
  }
}

/**
 * What the runs without an answer have in common, as the words after "runs":
 * "with 5 or more tool calls", "that call match_records". Null when the window
 * showed no driver.
 */
export function noAnswerDriver(m: Problem["metrics"]): string | null {
  const calls = typeof m.driverCalls === "number" ? count(m.driverCalls) : null;
  const tool = typeof m.driverTool === "string" ? m.driverTool : null;
  switch (m.driverKind) {
    case "calls":
      return calls ? `with ${calls} or more tool calls` : null;
    case "tool":
      return tool ? `that call ${tool}` : null;
    case "tool_calls":
      return tool && calls ? `that call ${tool} and make ${calls} or more tool calls` : null;
    default:
      return null;
  }
}

/** How the runs were read as ended without an answer, from what the project reports. */
export function noAnswerReading(m: Problem["metrics"]): string {
  return m.endingsRead === "tokens"
    ? "The project reports no finish reasons, so a run counts when its last model call returned no output tokens and no error; most of its runs report output tokens."
    : "A run counts when its last model call was cut off: its finish reason says it was stopped, or it reported none and no output tokens after earlier calls reported both.";
}

/** What to change about an issue, in a sentence. */
export function problemAdvice(problem: Problem): string {
  const m = problem.metrics;
  switch (problem.kind) {
    case "error_group":
      return problem.error ? errorAdvice(problem.error) : CLASS_ADVICE.other;
    case "error_burst":
      return "Look for an outage or a release of the tool's service at these times before changing the agent.";
    case "retry_while_failing":
      return problem.error?.noDetail
        ? "Return the reason with the error and say when a retry cannot help: the agent repeats the call because the code does not say why it failed."
        : "Make the error say what to change, or that a retry cannot help, so the agent stops repeating the call.";
    case "repeated_call":
      return num(m.duplicates) > 0
        ? "Say in the result that the agent already has the answer, or cache the call: the same arguments are sent again."
        : "Offer a batch version, or a result that covers more per call, to replace the run.";
    case "call_circle":
      return "Check what the last tool of the circle returns: it sends the agent back to the first.";
    case "slow_call":
      return "Make the tool faster, return at once with something to poll, or say in its description that it is slow, so the agent does not call it twice.";
    case "large_arguments":
      return num(m.resent) > 0
        ? "Offer a tool that takes only the change: the whole content is sent again each time and stays in the context of every later model call."
        : "Pass a reference instead of the content where you can: large arguments stay in the context of every later model call.";
    case "search_run":
      return "Read these searches, then rewrite the description of the tool they were looking for or add the missing tool.";
    case "guessed_tool":
      return "Rename the tool to the name the agent asks for, or add it as an alias, so the call is right the first time.";
    case "ended_on_failure":
      return "Make this error say what to do next, so the agent can recover or tell the user: in these sessions it stopped at the failure.";
    case "recovery_path": {
      const detour = problem.toolIds.slice(1).join(" and ");
      return `Put what ${detour} gave the agent into ${problem.toolIds[0] ?? "the tool"}'s error, its description or its own work, so the first call is right or the error says the next step.`;
    }
    case "segment_outlier":
      return `Compare the failed calls in ${String(m.segment)} with those in ${String(m.otherSegments)}: the difference is in how ${String(m.segment)} calls the tool (its instructions, its permissions, its sandbox).`;
    case "change_point":
      return `Look at what changed on ${dayOf(num(m.since))} in or around ${problem.toolIds[0] ?? "the tool"}: a release, a configuration, its service, or the agent's instructions.`;
    case "run_no_answer": {
      const where =
        typeof m.limitMs === "number"
          ? ` at ${duration(m.limitMs)} (a gateway, a function timeout or the agent's own budget)`
          : " (a client timeout, an abort signal or the agent's own budget)";
      const what = noAnswerDriver(m);
      const driver = what ? `, and why runs ${what} run into it` : "";
      return `Find what stops these runs before the model answers${where}${driver}. Return an error when it happens, so the run is not silent.`;
    }
    case "answer_truncated":
      return typeof m.outputLimit === "number"
        ? `Raise the output limit above ${count(m.outputLimit)} tokens where answers are cut, or ask for a shorter answer there.`
        : "Raise the output limit where answers are cut, or ask for a shorter answer there.";
    case "context_growth":
      return typeof m.growthTool === "string"
        ? `Keep less of ${m.growthTool}'s results in the context: cap or page them, or summarize earlier steps.`
        : "Keep less in the context as the run goes on: cap or page large tool results, or summarize earlier steps.";
    case "hidden_error":
      return `Make ${problem.toolIds[0] ?? "the tool"} report a failure as an error: an error status on the call, not an error message in a successful result.`;
    case "costlier_model":
      return `Run ${taskWords(m)} on ${routeModels(m).cheaper}: its runs cost ${percent(num(m.savingShare))} less and end no worse. The traces show how a run ends, not how good its answer is.`;
    case "fixed_call":
      return m.fixedDecision === true
        ? `Call ${problem.toolIds[0] ?? "the tool"} directly${typeof m.scopeSegment === "string" ? ` in ${m.scopeSegment}` : ""}, without the model call before it: these runs always make this call, with the same arguments.`
        : `Find out what the model call before ${problem.toolIds[0] ?? "the tool"} decides: the traces show that these runs make this one call, not whether the model chooses the runs or changes the arguments.`;
    case "chained_calls":
      return `Add one tool that runs ${problem.toolIds[0] ?? "the first tool"} and then ${problem.toolIds[1] ?? "the second"}, so the model call between them is not needed.`;
    case "never_works":
      return `Remove ${problem.toolIds[0] ?? "the tool"} from the agent, or make its call work first: no call of it worked in the window.`;
    case "time_limit_cut":
      return `Find the limit that stops runs at ${duration(num(m.limitMs))} (a gateway, a function timeout or the agent's own budget), and what keeps these runs working that long.`;
    case "tool_pending":
      return "Find what ends these runs right after the model asks for a tool: a step limit, a crash or a restart. Raise the step limit, or keep the last step for an answer, and return an error when a run is stopped.";
    case "empty_answer":
      return num(m.reasoningOnlyRuns) > 0
        ? "Check for an empty last message before the run ends, and ask the model again for an answer. Where the output is only reasoning, leave room for the answer after it."
        : "Check for an empty last message before the run ends, and ask the model again for an answer.";
  }
}
