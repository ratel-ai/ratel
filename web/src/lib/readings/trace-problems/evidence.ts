import {
  sendsArgumentHashes,
  sendsErrorText,
  type TelemetryCapabilities,
  type TelemetryGapKey,
} from "./capabilities";
import {
  noAnswerDriver,
  noAnswerReading,
  problemAdvice,
  routeModels,
  runCost,
  taskWords,
} from "./copy";
import type { TargetSpec } from "./target";
import { DEFAULT_PROBLEM_THRESHOLDS, type ProblemThresholds } from "./thresholds";
import type { ErrorClass, IssueTier, Problem, ProblemKind, ProblemMetric } from "./types";

/**
 * Whether an issue has the evidence to be shown. A pattern in the traces is
 * not an issue by itself: a coding agent calls its shell a hundred times in a
 * row and waits minutes on a build, and that is its work. An issue is shown
 * only when six things hold, each read from the traces:
 *
 * 1. scope: where it happens (the tool, the harness or agent, since when);
 * 2. effect: what it costs (failed or extra calls, time waited, tokens);
 * 3. cause: what in the traces names it (an error that says what was wrong,
 *    the very same arguments sent again, a detour that ends when the call works);
 * 4. control: a comparison that shows it is not the tool's normal (its own
 *    calls that worked, the same tool in other harnesses, before a day);
 * 5. change: a change someone can make, and who (the tool, the agent's setup,
 *    the tool's service); a tool the project does not own is not its to change;
 * 6. target: the number to watch, what it is now and what it should come to.
 *
 * Otherwise it is withheld, with the reason, and with the data that would let
 * it be judged. Pure.
 */

export const WITHHELD_REASONS = [
  /** The project sends no reasons with its failures, so a bare code says nothing about the tool. */
  "no_error_text",
  /** The message names no cause a rule can read. */
  "unknown_cause",
  /** Repeated calls whose arguments can't be compared: new work and repeated work look the same. */
  "no_argument_hashes",
  /** Calls repeated with different arguments: work, not waste. */
  "different_arguments",
  /** Slower than the tool's usual time: a level, not a change. A tool used for many things is slow by nature. */
  "no_baseline_change",
  /** Several sessions at once without a message saying the tool's service failed. */
  "not_a_service_failure",
  /** A pattern with no cause in the traces: a circle of tools, searches in a row. */
  "no_cause_in_traces",
  /** A detour that follows the tool's successes about as often as its failures: the agent's way of working, not the failure's cost. */
  "no_control",
  /** A name the agent asked for that is no tool of its own, but whose calls worked: it already resolves. */
  "name_resolves",
  /** The change would be to a tool the project's catalog does not hold: it comes with the harness. */
  "not_owned",
  /** A pattern to look at that the issue judge read as the agent's usual way of working (`sessionIssueModel`). */
  "judged_normal",
] as const;
export type WithheldReason = (typeof WITHHELD_REASONS)[number];

/** Who makes the change: the tool's owner (its description, schema or errors), whoever sets up the agent, or whoever runs the tool's service. */
export type ChangeOwner = "tool" | "agent_setup" | "service";

/** The number an issue's fix should move, now and where it should come to. */
export interface IssueTarget {
  measure: string;
  now: number;
  goal: number;
  unit: "share" | "ms" | "count";
  /** How to read the number again from timelines alone (`target.ts`); absent for a count, which is read by finding the issue again. */
  spec?: TargetSpec;
}

/** The six things an issue is shown on. */
export interface IssueEvidence {
  scope: string;
  effect: string;
  cause: string;
  control: string;
  change: { owner: ChangeOwner; text: string; owned: boolean | null };
  target: IssueTarget;
}

export type IssueVerdict =
  | { shown: true; cause: string; evidence: IssueEvidence }
  | { shown: false; reason: WithheldReason; needs: TelemetryGapKey | null };

export interface VerdictContext {
  /** The tools of the project's catalog; null or absent when it sent none, and then ownership is unknown. */
  owned?: ReadonlySet<string> | null;
  thresholds?: ProblemThresholds;
}

/** Error classes whose message names the cause. */
const NAMED: ReadonlySet<ErrorClass> = new Set<ErrorClass>([
  "validation",
  "not_found",
  "permission",
  "limit",
  "tool_unavailable",
  "not_connected",
  "wrong_tool",
]);
/** Error classes that are the tool's service failing. */
const SERVICE: ReadonlySet<ErrorClass> = new Set<ErrorClass>(["server", "timeout", "rate_limit"]);

const num = (value: ProblemMetric | undefined): number => (typeof value === "number" ? value : 0);
const has = (value: ProblemMetric | undefined): value is number => typeof value === "number";
const count = (n: number): string => Math.round(n).toLocaleString("en-US");
const plural = (n: number, one: string, many = `${one}s`): string =>
  `${count(n)} ${Math.round(n) === 1 ? one : many}`;
const pct = (share: number): string => {
  const value = share * 100;
  return value > 0 && value < 1
    ? `${(Math.round(value * 10) / 10).toLocaleString("en-US")}%`
    : `${Math.round(value)}%`;
};
function duration(ms: number): string {
  if (ms < 1_000) return `${count(ms)} ms`;
  if (ms < 60_000) return `${(Math.round(ms / 100) / 10).toLocaleString("en-US")} s`;
  if (ms < 3_600_000) return `${(Math.round(ms / 6_000) / 10).toLocaleString("en-US")} min`;
  return `${(Math.round(ms / 360_000) / 10).toLocaleString("en-US")} h`;
}
const day = (at: number): string =>
  new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

type CauseVerdict =
  | { ok: true; cause: string }
  | { ok: false; reason: WithheldReason; needs: TelemetryGapKey | null };

function errorCause(
  problem: Pick<Problem, "error" | "hint">,
  c: TelemetryCapabilities,
): CauseVerdict {
  const error = problem.error;
  if (!error) return { ok: false, reason: "unknown_cause", needs: null };
  if (error.noDetail) {
    // A bare code is the tool's own doing only where the project's other failures do say why.
    return sendsErrorText(c)
      ? {
          ok: true,
          cause:
            "The tool returns a code with no reason, while the project's other tools say why they failed.",
        }
      : { ok: false, reason: "no_error_text", needs: "error_text" };
  }
  if (SERVICE.has(error.errorClass))
    return { ok: true, cause: "The message says the tool's service failed." };
  if (NAMED.has(error.errorClass)) return { ok: true, cause: "The message names what was wrong." };
  if (problem.hint?.decided)
    return { ok: true, cause: "A decision model read the message and named the kind of fix." };
  return { ok: false, reason: "unknown_cause", needs: null };
}

/** Whether the traces hold what names the issue's cause. */
function causeOf(problem: Problem, c: TelemetryCapabilities, t: ProblemThresholds): CauseVerdict {
  const m = problem.metrics;
  switch (problem.kind) {
    case "error_group":
    case "retry_while_failing":
      return errorCause(problem, c);
    case "ended_on_failure":
      // Shown on the strength of the failure itself.
      if (problem.error) return errorCause(problem, c);
      return sendsErrorText(c)
        ? { ok: true, cause: "Sessions stopped right after this failure." }
        : { ok: false, reason: "no_error_text", needs: "error_text" };
    case "error_burst":
      return problem.error && SERVICE.has(problem.error.errorClass)
        ? {
            ok: true,
            cause:
              "The message says the tool's service failed, in several sessions within minutes.",
          }
        : {
            ok: false,
            reason: "not_a_service_failure",
            needs: problem.error?.noDetail && !sendsErrorText(c) ? "error_text" : null,
          };
    case "repeated_call":
      if (num(m.duplicates) > 0)
        return { ok: true, cause: "The same arguments were sent again in the same run." };
      return sendsArgumentHashes(c)
        ? { ok: false, reason: "different_arguments", needs: null }
        : { ok: false, reason: "no_argument_hashes", needs: "argument_hashes" };
    case "large_arguments":
      return num(m.resent) > 0
        ? {
            ok: true,
            cause: "Large arguments were sent again to the same tool in the same session.",
          }
        : { ok: false, reason: "no_cause_in_traces", needs: null };
    case "guessed_tool":
      // A name that resolves (an alias, a gateway that maps it) is not a problem: only the calls that failed are.
      return num(m.failed) > 0
        ? {
            ok: true,
            cause: "The agent asked for a tool by a name that does not exist, and the call failed.",
          }
        : { ok: false, reason: "name_resolves", needs: null };
    case "recovery_path":
      // A detour is the failure's cost only when it follows failures far more often than successes.
      return num(m.toolOkCalls) >= t.segmentMinCalls && num(m.lift) >= t.recoveryMinLift
        ? { ok: true, cause: "The same tools run between the failure and the call that works." }
        : { ok: false, reason: "no_control", needs: null };
    case "segment_outlier":
      return {
        ok: true,
        cause:
          "The same tool, in the same project, fails far more often on this agent than on the others.",
      };
    case "change_point":
      return {
        ok: true,
        cause:
          m.measure === "latency"
            ? "The tool became slower from one day on, and stayed slower."
            : "The tool started failing more from one day on, and kept failing.",
      };
    case "costlier_model":
      // Read against a control of its own: the same task's runs on the other model.
      return {
        ok: true,
        cause:
          "The same task runs on two models in the same weeks, and its runs on the cheaper one end no worse.",
      };
    case "run_no_answer":
      // The detector keeps a run only when its last model call was cut off and no span of it failed.
      return {
        ok: true,
        cause:
          "The last model call of these runs was cut off before the model answered, and no span of them ended on an error.",
      };
    case "answer_truncated":
      // The finish reason itself says it: the model reached its output limit.
      return {
        ok: true,
        cause: "The model stopped because it reached its output limit, so the answer is cut.",
      };
    case "context_growth":
      // The input tokens of every step are measured, one model call a step.
      return {
        ok: true,
        cause:
          "Each step of these runs sends more input than the step before: the context keeps growing.",
      };
    case "hidden_error":
      // The result itself opens with the error, and the call says it worked.
      return {
        ok: true,
        cause:
          "The tool puts its error in a successful result, so the call counts as a success and the agent goes on.",
      };
    case "fixed_call":
      // The run's own steps say it: one tool call, a model call before it and one after.
      return {
        ok: true,
        cause:
          "These runs make one tool call, always the same tool, with a model call before it and one after.",
      };
    case "chained_calls":
      // Read call by call: the tool after the first one, and the model calls between them.
      return {
        ok: true,
        cause:
          "After the first tool works, the next call is the second tool, with one model call between them and nothing else.",
      };
    case "never_works":
      // The traces prove it alone: no finished call of the tool worked.
      return { ok: true, cause: "No call of this tool worked in the window." };
    case "time_limit_cut":
      return {
        ok: true,
        cause:
          "These runs stop at the same length, far over the usual run, while still working, and few runs go past it.",
      };
    case "tool_pending":
      // The run's own steps say it: the last thing it holds is a request for a tool.
      return {
        ok: true,
        cause:
          "The last model call of these runs asked for a tool, and no tool call started after it.",
      };
    case "empty_answer":
      return {
        ok: true,
        cause:
          "The last model call of these runs ended its turn by itself and returned no visible text.",
      };
    case "slow_call":
      return { ok: false, reason: "no_baseline_change", needs: null };
    case "call_circle":
    case "search_run":
      return { ok: false, reason: "no_cause_in_traces", needs: null };
  }
}

/** The kinds whose change is to the tool itself. */
function ownerOf(problem: Pick<Problem, "kind" | "error">): ChangeOwner {
  switch (problem.kind) {
    case "segment_outlier":
    case "run_no_answer":
    case "answer_truncated":
    case "context_growth":
    case "fixed_call":
    case "costlier_model":
    case "time_limit_cut":
    case "tool_pending":
    case "empty_answer":
      return "agent_setup";
    case "hidden_error":
    case "chained_calls":
      return "tool";
    case "error_burst":
      return "service";
    case "change_point":
      return "service";
    case "error_group":
      return problem.error && SERVICE.has(problem.error.errorClass) ? "service" : "tool";
    default:
      return "tool";
  }
}

/**
 * A tool's share of calls failing with one message, now, and where it should
 * come to: none, once the change the message names is made; for the tool's
 * service failing, the level of the project's other tools, or half of now.
 */
function failureTarget(problem: Problem, measure: string, failed: number): IssueTarget | null {
  const m = problem.metrics;
  if (!has(m.toolCalls) || m.toolCalls === 0) return null;
  const now = failed / m.toolCalls;
  const service = problem.error !== undefined && SERVICE.has(problem.error.errorClass);
  const goal = !service
    ? 0
    : has(m.otherToolsRate) && m.otherToolsRate < now
      ? m.otherToolsRate
      : now / 2;
  const toolId = problem.toolIds[0];
  return {
    measure,
    now,
    goal,
    unit: "share",
    ...(toolId && problem.error
      ? { spec: { read: "message_share" as const, toolId, errorKey: problem.error.key } }
      : {}),
  };
}

/** The six parts, or the first that the traces don't hold (null). */
export function issueEvidence(problem: Problem, ctx: VerdictContext = {}): IssueEvidence | null {
  const m = problem.metrics;
  const tool = problem.toolIds[0] ?? "the tool";
  const sessions = plural(problem.sessions, "session");
  const owner = ownerOf(problem);
  const owned = owner === "tool" && ctx.owned && ctx.owned.size > 0 ? ctx.owned.has(tool) : null;
  const change = { owner, owned, text: problemAdvice(problem) };
  const waited = problem.toolMs > 0 ? `, ${duration(problem.toolMs)} in the tool` : "";
  const toolControl = (): string | null => {
    if (!has(m.toolCalls)) return null;
    const worked = m.toolCalls - num(m.toolFailures);
    return worked > 0
      ? `${count(worked)} of ${plural(m.toolCalls, "call")} of ${tool} worked in the same window.`
      : `${tool} did not work once in ${plural(m.toolCalls, "call")}.`;
  };
  const build = (parts: Omit<IssueEvidence, "change"> | null): IssueEvidence | null =>
    parts ? { ...parts, change } : null;
  switch (problem.kind) {
    case "error_group": {
      const control = toolControl();
      const target = failureTarget(
        problem,
        `Share of ${tool}'s calls failing with this message`,
        problem.calls,
      );
      if (!control || !target) return null;
      return build({
        scope: `${tool}, in ${sessions}.`,
        effect: `${plural(problem.calls, "failed call")}${waited}.`,
        cause: problem.error?.template
          ? `"${problem.error.template}"`
          : "The message names the cause.",
        control,
        target,
      });
    }
    case "retry_while_failing":
      return build({
        scope: `${tool}, in ${sessions}.`,
        effect: `${plural(problem.calls, "failed call")} in ${plural(problem.occurrences, "run")} of up to ${count(num(m.maxFailures))} in a row${waited}.`,
        cause: problem.error?.template
          ? `"${problem.error.template}", sent again without a change.`
          : "The same failure, called again without a change.",
        control: `${count(num(m.recovered))} of ${plural(problem.occurrences, "run")} ended with a call that worked: the rest gave up or moved on.`,
        target: {
          measure: `Runs of ${tool} failing ${count(3)} or more times in a row`,
          now: problem.occurrences,
          goal: 0,
          unit: "count",
        },
      });
    case "ended_on_failure": {
      if (!has(m.toolFailedSessions) || m.toolFailedSessions === 0) return null;
      return build({
        scope: `${tool}, in ${sessions}.`,
        effect: `${sessions} ended right after a failed call of ${tool}.`,
        cause: problem.error?.template
          ? `"${problem.error.template}"`
          : "The session's last call failed.",
        control: `Of ${plural(m.toolFailedSessions, "session")} where ${tool} failed, ${count(problem.sessions)} ended there; the rest went on.`,
        target: {
          measure: `Share of sessions where ${tool} failed that end on it`,
          now: problem.sessions / m.toolFailedSessions,
          goal: 0,
          unit: "share",
        },
      });
    }
    case "error_burst":
      return build({
        scope: `${tool}, in up to ${plural(num(m.maxSessions), "session")} at once.`,
        effect: `${plural(problem.calls, "failed call")} in ${plural(problem.occurrences, "burst")}.`,
        cause: problem.error?.template
          ? `"${problem.error.template}"`
          : "The tool's service failed.",
        control: "Each burst is several times denser than the error's own rate over the window.",
        target: {
          measure: `Bursts of this error`,
          now: problem.occurrences,
          goal: 0,
          unit: "count",
        },
      });
    case "repeated_call":
      return build({
        scope: `${tool}, in ${sessions}.`,
        effect: `${plural(num(m.duplicates), "call")} sent arguments already sent.`,
        cause: "The same argument hash, sent again in one run.",
        control: `${count(problem.calls - num(m.duplicates))} of ${plural(problem.calls, "call")} in these runs sent new arguments.`,
        target: {
          measure: `Calls of ${tool} repeating arguments already sent`,
          now: num(m.duplicates),
          goal: 0,
          unit: "count",
        },
      });
    case "large_arguments":
      return build({
        scope: `${tool}, in ${sessions}.`,
        effect: `${plural(num(m.resent), "call")} sent large arguments again, up to ${count(num(m.maxBytes) / 1_000)} KB.`,
        cause: "Large arguments sent again to the same tool in the same session.",
        control:
          "The first send in each session is counted as needed; only the ones after it are counted.",
        target: {
          measure: `Large arguments sent again to ${tool}`,
          now: num(m.resent),
          goal: 0,
          unit: "count",
        },
      });
    case "guessed_tool":
      return build({
        scope: `${String(m.requested)}, asked for in ${sessions}.`,
        effect: `${plural(num(m.failed), "failed call")} that asked for a name that is no tool.`,
        cause: `The agent asked for ${String(m.requested)}; ${tool} ran instead.`,
        control: `${String(m.requested)} is not a tool the agent has.`,
        target: {
          measure: `Failed calls asking for ${String(m.requested)}`,
          now: num(m.failed),
          goal: 0,
          unit: "count",
        },
      });
    case "recovery_path": {
      const detour = problem.toolIds.slice(1).join(", then ");
      return build({
        scope: `${tool}, then ${detour}, then ${tool} again: ${plural(problem.occurrences, "time")} in ${sessions}.`,
        effect: `${plural(num(m.detourCalls), "extra call")}, ${duration(num(m.detourWaitedMs))} waited on them.`,
        cause:
          typeof m.errorTemplate === "string"
            ? `After "${String(m.errorTemplate)}", the agent runs ${detour}, and the call then works.`
            : `After the failure the agent runs ${detour}, and the call then works.`,
        control: `${pct(num(m.afterFailureShare))} of ${tool}'s failures are followed by ${detour}; ${pct(num(m.afterSuccessShare))} of its ${plural(num(m.toolOkCalls), "call")} that worked are (${count(num(m.lift))}× as often).`,
        // Proven by sessions that did the step first: the target is their rate, for the calls made without it. A
        // failure the step prevents can be a check the agent is meant to pass, so the refusals are never pushed to none.
        target:
          has(m.stepFirstCalls) &&
          m.stepFirstCalls > 0 &&
          num(m.stepFirstRate) <= num(m.withoutStepRate) / 2
            ? {
                measure: `Share of ${tool}'s calls failing when made without ${String(m.siblings || problem.toolIds.slice(1).join(", "))} first`,
                now: num(m.withoutStepRate),
                goal: num(m.stepFirstRate),
                unit: "share",
                spec: {
                  read: "without_step_failure_share",
                  toolId: tool,
                  steps:
                    typeof m.siblings === "string" && m.siblings.length > 0
                      ? m.siblings.split(", ")
                      : problem.toolIds.slice(1),
                },
              }
            : {
                measure: `Share of ${tool}'s failures recovered through ${detour}`,
                now: num(m.afterFailureShare),
                goal: 0,
                unit: "share",
              },
      });
    }
    case "segment_outlier":
      return build({
        scope: `${tool} in ${String(m.segment)}.`,
        effect: `${plural(num(m.segmentFailures), "failed call")} of ${count(num(m.segmentCalls))}: ${count(num(m.excessFailures))} more than at the other agents' rate.`,
        cause: `${tool} fails ${pct(num(m.rate))} of the time in ${String(m.segment)}.`,
        control: `In ${String(m.otherSegments)} it fails ${pct(num(m.otherRate))} of ${count(num(m.otherCalls))} calls.`,
        target: {
          measure: `Share of ${tool}'s calls failing in ${String(m.segment)}`,
          now: num(m.rate),
          goal: num(m.otherRate),
          unit: "share",
          spec: { read: "segment_failure_share", toolId: tool, segment: String(m.segment) },
        },
      });
    case "change_point": {
      const since = day(num(m.since));
      if (m.measure === "latency") {
        return build({
          scope: `${tool}, since ${since}.`,
          effect: `${duration(num(m.excessMs))} more waited on ${tool} than at its level before.`,
          cause: `The session waits ${duration(num(m.after))} on ${tool} at the median since ${since}.`,
          control: `Before ${since}: ${duration(num(m.before))} at the median, over ${plural(num(m.beforeCalls), "call")}.`,
          target: {
            measure: `Median time the session waits on ${tool}`,
            now: num(m.after),
            goal: num(m.before),
            unit: "ms",
            spec: { read: "waited_median", toolId: tool },
          },
        });
      }
      return build({
        scope: `${tool}, since ${since}.`,
        effect: `${plural(num(m.excessFailures), "failed call")} more than at its rate before.`,
        cause: `${tool} fails ${pct(num(m.after))} of the time since ${since}.`,
        control: `Before ${since}: ${pct(num(m.before))} of ${plural(num(m.beforeCalls), "call")}.`,
        target: {
          measure: `Share of ${tool}'s calls failing`,
          now: num(m.after),
          goal: num(m.before),
          unit: "share",
          spec: { read: "failure_share", toolId: tool },
        },
      });
    }
    case "run_no_answer": {
      const what = noAnswerDriver(m);
      const limit = has(m.limitMs) ? duration(m.limitMs) : null;
      const atLimit = limit ? `${count(num(m.atLimit))} of them stopped at ${limit} or later` : "";
      return build({
        scope: `${plural(problem.occurrences, "run")} of ${count(num(m.runs))}, in ${sessions}.`,
        effect: `${plural(problem.occurrences, "run")} ended without an answer and without an error, after ${duration(num(m.lostMs))} of waiting in all.`,
        cause: what
          ? `Of ${plural(num(m.driverRuns), "run")} ${what}, ${pct(num(m.driverRate))} ended without an answer (${count(num(m.driverHit))}); of the ${count(num(m.otherRuns))} others, ${pct(num(m.otherRate))} (${count(num(m.otherHit))}).${limit ? ` ${atLimit}.` : ""}`
          : limit
            ? `${atLimit}: a limit ends them, not the work.`
            : "The last model call of each was cut off before the model answered.",
        control: `${noAnswerReading(m)}${limit ? ` Of ${plural(num(m.answeredRuns), "run")} that answered, ${count(num(m.answeredOverLimit))} took ${limit} or longer.` : ""}`,
        target: {
          measure: "Share of runs that end without an answer",
          now: num(m.noAnswerRate),
          goal: what ? num(m.otherRate) : 0,
          unit: "share",
        },
      });
    }
    case "answer_truncated": {
      const limit = has(m.outputLimit)
        ? ` Most stop at ${count(m.outputLimit)} output tokens.`
        : "";
      const model =
        typeof m.topModel === "string"
          ? ` ${pct(num(m.topModelShare))} are calls of ${m.topModel}.`
          : "";
      return build({
        scope: `${plural(num(m.truncatedCalls), "model call")} in ${sessions}.`,
        effect: `${plural(num(m.truncatedCalls), "answer")} cut short; the agent went on after ${count(num(m.continuedAfter))} of them.`,
        cause: `Their finish reason says the model reached its output limit.${limit}${model}`,
        control: `Of ${plural(num(m.modelCalls), "model call")} that report a finish reason, ${pct(num(m.truncatedRate))} stopped at the limit.`,
        target: {
          measure: "Share of model calls cut at the output limit",
          now: num(m.truncatedRate),
          goal: 0,
          unit: "share",
        },
      });
    }
    case "context_growth": {
      const tool =
        typeof m.growthTool === "string"
          ? ` ${m.growthTool} makes ${pct(num(m.growthToolShare))} of the tool calls while it grows.`
          : "";
      return build({
        scope: `${plural(problem.occurrences, "run")} of ${count(num(m.runs))} with enough model calls to tell, in ${sessions}.`,
        effect: `Their input grows from ${count(num(m.medianFirstInput))} to ${count(num(m.medianLastInput))} tokens at the median; ${pct(num(m.cachedShare))} of it came from the provider's cache.`,
        cause: `Almost every step sends more input than the step before.${tool}`,
        control: `Of ${plural(num(m.runs), "run")} with enough model calls, ${pct(num(m.growingRate))} grow this way.`,
        target: {
          measure: "Share of runs whose context keeps growing",
          now: num(m.growingRate),
          goal: 0,
          unit: "share",
        },
      });
    }
    case "hidden_error":
      return build({
        scope: `${tool}, in ${sessions}.`,
        effect: `${plural(problem.occurrences, "call")} counted as a success, and the agent went on without trying again.`,
        cause: `The result opens with an error while the call reports none${typeof m.errorClass === "string" ? `; ${pct(num(m.errorClassShare))} open as ${m.errorClass}` : ""}.`,
        control: `Of ${plural(num(m.capturedCalls), "call")} of ${tool} whose result was captured, ${pct(num(m.hiddenRate))} hide an error; ${count(num(m.retried))} were tried again at once.`,
        target: {
          measure: `Share of ${tool}'s calls that hide an error in a successful result`,
          now: num(m.hiddenRate),
          goal: 0,
          unit: "share",
        },
      });
    case "fixed_call": {
      const toolRuns = num(m.toolRuns);
      return build({
        scope: `${plural(num(m.fixedRuns), "run")} of ${count(num(m.runs))}, in ${sessions}.`,
        effect: `Each pays a model call before its one tool call: ${stepEffect(m)}.`,
        cause:
          m.fixedDecision === true
            ? `${typeof m.scopeSegment === "string" ? `In ${m.scopeSegment}` : "In this project"}, ${count(num(m.scopeFixedRuns))} of ${plural(num(m.scopeRuns), "run")} make this one call, and ${count(num(m.sameArgsRuns))} of ${count(num(m.hashedRuns))} send ${tool} the same arguments: the model call before it decides nothing.`
            : m.sameArgs === true
              ? `${count(num(m.sameArgsRuns))} of ${count(num(m.hashedRuns))} of these runs send ${tool} the same arguments, but the model call before it still decides which runs make the call.`
              : `These runs call ${tool} and nothing else. The traces do not show whether the model call before it changes the arguments.`,
        control: `Of ${plural(num(m.oneCallRuns), "run")} with one tool call, ${pct(num(m.oneCallShare))} call ${tool}; of ${plural(toolRuns, "run")} that call ${tool}, ${pct(toolRuns > 0 ? num(m.fixedRuns) / toolRuns : 0)} make no other call.`,
        target: {
          measure: `Share of runs that pay a model call to make one call of ${tool}`,
          now: num(m.fixedRunShare),
          goal: 0,
          unit: "share",
          spec: { read: "fixed_call_share", toolId: tool },
        },
      });
    }
    case "costlier_model": {
      const { model, cheaper } = routeModels(m);
      return build({
        scope: `${plural(num(m.modelRuns), "run")} of ${taskWords(m)} on ${model}, in ${sessions}.`,
        effect: `Each costs ${runCost(num(m.costPerRun))}, against ${runCost(num(m.cheaperCostPerRun))} on ${cheaper}: $${num(m.savingUsd).toFixed(2)} more over these runs.`,
        cause: `The same task on ${cheaper} costs ${pct(num(m.savingShare))} less, a run and a token ($${num(m.cheaperPricePerMTok).toFixed(2)} a million tokens against $${num(m.pricePerMTok).toFixed(2)}), and its runs end no worse.`,
        control: `${plural(num(m.cheaperRuns), "run")} on ${cheaper}: ${count(num(m.cheaperFailedRuns))} failed (${count(num(m.failedRuns))} of ${count(num(m.modelRuns))} on ${model}), ${count(num(m.cheaperNoAnswerRuns))} ended without an answer (${count(num(m.noAnswerRuns))}), ${num(m.cheaperToolErrorsPerRun)} tool errors a run (${num(m.toolErrorsPerRun)}), ${num(m.cheaperStepsPerRun)} model calls a run (${num(m.stepsPerRun)}). The first model call reads ${count(num(m.cheaperFirstInputTokens))} tokens at the median, against ${count(num(m.firstInputTokens))}. The traces show how a run ends, not how good its answer is.`,
        target: {
          measure: `Share of runs on ${model}`,
          now: num(m.modelShare),
          goal: num(m.modelShareWithout),
          unit: "share",
          spec: { read: "model_run_share", model },
        },
      });
    }
    case "chained_calls": {
      const second = problem.toolIds[1] ?? "the second tool";
      return build({
        scope: `${tool} then ${second}, in ${sessions}.`,
        effect: `${plural(num(m.chainedCalls), "model call")} between the two tools: ${stepEffect(m)}.`,
        cause: `After ${tool} works, the next call is ${second}, with one model call between them and nothing else.`,
        control: `Of ${plural(num(m.firstCalls), "call")} of ${tool} that worked, ${pct(num(m.chainedShare))} are followed this way: ${pct(num(m.firstHalfShare))} in the first half of the window, ${pct(num(m.secondHalfShare))} in the second.`,
        target: {
          measure: `Share of runs with a model call between ${tool} and ${second}`,
          now: num(m.chainedRunShare),
          goal: 0,
          unit: "share",
          spec: { read: "chained_share", toolId: tool, next: second },
        },
      });
    }
    case "never_works":
      return build({
        scope: `${tool}, in ${sessions}.`,
        effect: `${plural(num(m.failures) || problem.calls, "failed call")}${waited}; ${plural(num(m.endedSessions), "session")} ended on it.`,
        cause: `No call of ${tool} worked in the window${num(m.errorMessages) > 0 ? `; ${pct(num(m.topErrorShare))} failed with one message, of ${plural(num(m.errorMessages), "message")} in all` : ""}.`,
        control: `${tool} did not work once in ${plural(num(m.toolCalls) || problem.calls, "call")}, over ${plural(num(m.failedDays), "day")}.`,
        target: {
          measure: `Share of ${tool}'s calls that fail`,
          now: 1,
          goal: 0,
          unit: "share",
          spec: { read: "failure_share", toolId: tool },
        },
      });
    case "time_limit_cut":
      return build({
        scope: `${plural(num(m.cutRuns), "run")} of ${count(num(m.runs))}, in ${sessions}.`,
        effect: `${plural(num(m.cutRuns), "run")} stopped at ${duration(num(m.limitMs))} while still working; ${count(num(m.failedCutRuns))} of them failed, the rest ended without an answer the traces can read. ${duration(num(m.lostMs))} in all.`,
        cause: `Run lengths gather at ${duration(num(m.limitMs))}, ${count(num(m.limitMs) / Math.max(1, num(m.medianRunMs)))} times the median run of ${duration(num(m.medianRunMs))}.`,
        control: `${count(num(m.longerRuns))} of ${plural(num(m.runs), "run")} went past ${duration(num(m.limitMs))}. Of ${plural(num(m.atLimitRuns), "run")} at that length, ${count(num(m.idleRuns))} sat idle at the end and are not counted.`,
        target: {
          measure: `Runs that stop at ${duration(num(m.limitMs))} while still working`,
          now: num(m.cutRuns),
          goal: 0,
          unit: "count",
        },
      });
    case "tool_pending":
      return build({
        scope: `${plural(problem.occurrences, "run")} of ${count(num(m.runs))}, in ${sessions}.`,
        effect: `${plural(problem.occurrences, "run")} stopped before the tool ran and gave no answer, with no error to say so, after ${duration(num(m.lostMs))} in all.`,
        cause:
          "The last model call of each asked for a tool, and no tool call of the run started after it: something ended the run first.",
        control: `Of ${plural(num(m.runs), "run")} that report how their model calls ended, ${pct(num(m.endedRate))} stop this way.`,
        target: {
          measure: "Share of runs that stop before a tool they asked for",
          now: num(m.endedRate),
          goal: 0,
          unit: "share",
        },
      });
    case "empty_answer": {
      const reasoning = num(m.reasoningOnlyRuns);
      return build({
        scope: `${plural(problem.occurrences, "run")} of ${count(num(m.runs))}, in ${sessions}.`,
        effect: `${plural(problem.occurrences, "run")} ended with nothing for the person to read, and with no error to say so.`,
        cause: `The last model call of each ended its turn by itself with no visible text${reasoning > 0 ? `; ${count(reasoning)} of them wrote only reasoning` : ""}.`,
        control: `Of ${plural(num(m.runs), "run")} that report how their model calls ended, ${pct(num(m.endedRate))} end empty. A call that sent no output count is not read.`,
        target: {
          measure: "Share of runs that end on an empty answer",
          now: num(m.endedRate),
          goal: 0,
          unit: "share",
        },
      });
    }
    case "slow_call":
    case "call_circle":
    case "search_run":
      return null;
  }
}

/** What the model step of a fixed-step issue costs: at the median, and in all. */
function stepEffect(m: Readonly<Record<string, ProblemMetric>>): string {
  const time = has(m.stepMs) && m.stepMs > 0 ? ` and ${duration(m.stepMs)}` : "";
  const usd = has(m.stepCostUsd) && m.stepCostUsd > 0 ? `, $${m.stepCostUsd.toFixed(2)}` : "";
  return `${count(num(m.stepTokens))} tokens${time} at the median, ${count(num(m.stepTokensTotal))} tokens${usd} in all`;
}

/**
 * The reasons a pattern held back for want of a cause is still listed to look
 * at (`sessionIssues`), where it stands out from the agent's own way of
 * working (`analyze.ts`): failures in several sessions at once, and a loop
 * whose rounds fail.
 */
export const LOOK_AT_PATTERN_REASONS = [
  "not_a_service_failure",
  "no_cause_in_traces",
] as const satisfies readonly WithheldReason[];
export type LookAtPatternReason = (typeof LOOK_AT_PATTERN_REASONS)[number];

/** What a pattern listed to look at says in place of its cause, and what no trace shows of it. */
const LOOK_AT_PATTERN: Record<LookAtPatternReason, { cause: string; control: string }> = {
  not_a_service_failure: {
    cause:
      "Not known: several sessions failed at once, and no message says the tool's service failed.",
    control: "Each burst is several times denser than the error's own rate over the window.",
  },
  no_cause_in_traces: {
    cause:
      "Not known: the agent goes round the same tools while some of their calls fail, and nothing in the traces names why.",
    control: "None: no rule reads a cause for this loop.",
  },
};

/** What a pattern listed to look at costs, in numbers. */
function lookAtEffect(problem: Problem): string {
  const m = problem.metrics;
  const waited = problem.toolMs > 0 ? `, ${duration(problem.toolMs)} in the tool` : "";
  switch (problem.kind) {
    case "call_circle":
      return `${plural(problem.occurrences, "loop")}, ${plural(problem.calls, "call")} of which ${count(num(m.errors))} failed${waited}.`;
    case "error_burst":
      return `${plural(problem.calls, "failed call")} in ${plural(problem.occurrences, "burst")}.`;
    default:
      return `${plural(problem.occurrences, "time")}, ${plural(problem.calls, "call")}${waited}.`;
  }
}

/**
 * A pattern held back for want of a cause, listed to look at: where, what it
 * costs, and in place of its cause and its control what the traces lack. No
 * change is named, so no fix: the row says what to read. Pure.
 */
export function lookAtEvidence(
  problem: Problem,
  reason: LookAtPatternReason,
  ctx: VerdictContext = {},
): IssueEvidence {
  const tools = problem.toolIds.length > 0 ? problem.toolIds.join(", then ") : "Tool searches";
  const owner = ownerOf(problem);
  const tool = problem.toolIds[0];
  const owned =
    owner === "tool" && tool && ctx.owned && ctx.owned.size > 0 ? ctx.owned.has(tool) : null;
  const words = LOOK_AT_PATTERN[reason];
  return {
    scope: `${tools}, in ${plural(problem.sessions, "session")}.`,
    effect: lookAtEffect(problem),
    cause: words.cause,
    control: words.control,
    change: {
      owner,
      owned,
      text: "Read a few of these sessions to see why it happens; no change is named, since the traces do not say why.",
    },
    target: { measure: "Times this happens", now: problem.occurrences, goal: 0, unit: "count" },
  };
}

/** The verdict on one issue, given what the project sends and what it owns. */
export function issueVerdict(
  problem: Problem,
  c: TelemetryCapabilities,
  ctx: VerdictContext = {},
): IssueVerdict {
  const cause = causeOf(problem, c, ctx.thresholds ?? DEFAULT_PROBLEM_THRESHOLDS);
  if (!cause.ok) return { shown: false, reason: cause.reason, needs: cause.needs };
  const evidence = issueEvidence(problem, ctx);
  if (!evidence) return { shown: false, reason: "no_control", needs: null };
  if (evidence.change.owned === false) return { shown: false, reason: "not_owned", needs: null };
  return { shown: true, cause: cause.cause, evidence };
}

/** Issues withheld, counted by reason, for the page to say what it did not show and why. */
/** The kinds whose fix needs a cause the contrast found: without one, what to change is not known. */
const CAUSE_NEEDED: ReadonlySet<ProblemKind> = new Set(["answer_truncated", "context_growth"]);

/**
 * An issue's tier before any fix is measured (a measured fix makes it
 * `verified`, read where fixes are). Every issue listed has passed the
 * evidence check, so its cause is in the traces: `supported`. On the kinds
 * whose cause is searched for by contrast alone, it is `supported` only when
 * the search found one, else `hypothesis`.
 */
export function issueTier(
  problem: Pick<Problem, "kind" | "cause"> & Partial<Pick<Problem, "metrics">>,
): IssueTier {
  if (CAUSE_NEEDED.has(problem.kind)) return problem.cause?.cause ? "supported" : "hypothesis";
  // A model call before one fixed call decides nothing only where it chooses neither the runs nor the arguments.
  if (problem.kind === "fixed_call")
    return problem.metrics?.fixedDecision === true ? "supported" : "hypothesis";
  return "supported";
}

export interface WithheldCount {
  reason: WithheldReason;
  issues: number;
  sessions: number;
}

export const WITHHELD_REASON_TEXT: Readonly<Record<WithheldReason, string>> = {
  no_error_text:
    "Failures with only a code: these traces carry no reason, so the tool can't be told apart from the telemetry.",
  unknown_cause: "Failures whose message names no cause a rule can read.",
  no_argument_hashes:
    "Calls repeated one after another: without argument hashes, new work can't be told from repeated work.",
  different_arguments:
    "Calls repeated with different arguments each time: that is work, not waste.",
  no_baseline_change:
    "Calls slower than the tool's usual time: a tool used for many things is slow by nature. A tool that became slower from a day on is shown on its own.",
  not_a_service_failure:
    "The same failure in several sessions at once, with no message saying the tool's service failed.",
  no_cause_in_traces:
    "Patterns these traces can't explain: the same tools in a circle, searches in a row.",
  no_control:
    "Detours after a failure that follow the tool's successes about as often, or with too few successes to compare: the agent's way of working, not the failure's cost.",
  name_resolves:
    "Tool names the agent asked for that are not its own, but whose calls worked: the name already resolves.",
  not_owned:
    "Issues of tools the project's catalog does not hold: they come with the agent itself, so there is nothing of the project's to change.",
  judged_normal:
    "Patterns to look at that Ratel's agent read as the agent's usual way of working, not a failure.",
};
