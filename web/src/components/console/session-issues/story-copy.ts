import type { ProblemKind } from "@/lib/readings/trace-problems/types";
import { formatDuration } from "@/lib/synthesis/traces/v2/format";
import type { StoryStep } from "@/lib/views/health/session-issues/session-story";
import { formatArgBytes } from "./copy";

/**
 * What happened in a session, in a few plain sentences: the issue's first
 * occurrence told from its steps (which tool, what came back, how long it
 * took) and what the agent did right after. Pure, so the page and its tests
 * say the same thing.
 */

type Call = Extract<StoryStep, { kind: "call" }>;
type Search = Extract<StoryStep, { kind: "search" }>;

/** A failure answered at once came back before the tool did any work. */
const AT_ONCE_MS = 5;

const quote = (text: string) => `“${text}”`;

function failed(call: Call): string {
  const when =
    call.tookMs !== null && call.tookMs <= AT_ONCE_MS
      ? "at once, before doing any work"
      : call.tookMs !== null
        ? `after ${formatDuration(call.tookMs)}`
        : "";
  const said = call.error ? `: ${quote(call.error)}` : ", with no message";
  return `it failed${when ? ` ${when}` : ""}${said}`;
}

/** What the agent did after a step: the same tool again, another tool, or nothing. */
function next(steps: readonly StoryStep[], from: number, toolId: string): string {
  const after = steps.slice(from + 1).find((step): step is Call | Search => step.kind !== "ask");
  if (!after) return "The session ended there.";
  if (after.kind === "search")
    return after.query
      ? `Then it searched for ${quote(after.query)}.`
      : "Then it searched for a tool.";
  if (after.toolId === toolId)
    return after.outcome === "ok"
      ? `Then it called ${toolId} again, and that worked.`
      : `It called ${toolId} again, and it failed again.`;
  return `Then it moved on to ${after.toolId}.`;
}

/** The run of the issue's steps that starts at its first one. */
function firstRun(steps: readonly StoryStep[]): { start: number; run: (Call | Search)[] } | null {
  const start = steps.findIndex((step) => step.kind !== "ask" && step.issue);
  if (start < 0) return null;
  const run: (Call | Search)[] = [];
  for (let i = start; i < steps.length; i += 1) {
    const step = steps[i]!;
    if (step.kind === "ask") continue;
    if (!step.issue) break;
    run.push(step);
  }
  return { start, run };
}

export function whatHappened(kind: ProblemKind, steps: readonly StoryStep[]): string | null {
  const found = firstRun(steps);
  if (!found) return null;
  const { start, run } = found;
  const calls = run.filter((step): step is Call => step.kind === "call");
  const first = calls[0];
  const end = start + run.length - 1;
  switch (kind) {
    case "error_group":
    case "error_burst":
    case "ended_on_failure":
      return first
        ? `The agent called ${first.toolId}, and ${failed(first)}. ${next(steps, start, first.toolId)}`
        : null;
    case "retry_while_failing":
      return first
        ? `The agent called ${first.toolId} ${calls.length} times in a row, and each time ${failed(first)}. ${next(steps, end, first.toolId)}`
        : null;
    case "repeated_call": {
      if (!first) return null;
      // Every call of the issue in the session, over all its runs: a run can be broken by a call made in parallel.
      const all = steps.filter((step): step is Call => step.kind === "call" && step.issue);
      const sizes = new Set(all.map((call) => call.argsBytes));
      const same =
        sizes.size === 1 && first.argsBytes !== null
          ? `, each time with ${formatArgBytes(first.argsBytes)} of arguments`
          : "";
      return `The agent called ${first.toolId} ${all.length} times one after another${same}, where one call covering more would do.`;
    }
    case "call_circle":
      return calls.length > 0
        ? `The agent went ${calls.map((call) => call.toolId).join(" → ")}, round and round, without getting anywhere.`
        : null;
    case "slow_call":
      return first && first.tookMs !== null
        ? `The agent called ${first.toolId}, and it took ${formatDuration(first.tookMs)} to answer.`
        : null;
    case "large_arguments":
      return first && first.argsBytes !== null
        ? `The agent sent ${first.toolId} ${formatArgBytes(first.argsBytes)} of arguments${calls.length > 1 ? `, ${calls.length} times in this session` : ""}.`
        : null;
    case "search_run": {
      const searches = run.filter((step): step is Search => step.kind === "search");
      const said = searches.flatMap((search) => (search.query ? [quote(search.query)] : []));
      return `The agent searched ${searches.length} times in a row without calling a tool${said.length > 0 ? `: ${said.join(", ")}` : ""}. ${next(steps, end, "")}`;
    }
    case "guessed_tool":
      return first
        ? `The agent asked for a tool by a name it does not have, and ${first.toolId} ran instead.`
        : null;
    case "recovery_path": {
      if (!first) return null;
      const detour = [...new Set(calls.slice(1, -1).map((call) => call.toolId))];
      return detour.length > 0
        ? `The agent called ${first.toolId}, and ${failed(first)}. It ran ${detour.join(", then ")}, and ${first.toolId} then worked.`
        : null;
    }
    case "segment_outlier":
      return first
        ? `The agent called ${first.toolId}, and ${failed(first)}: on this agent it fails far more often than on the others.`
        : null;
    case "change_point":
      return first
        ? first.outcome === "error"
          ? `The agent called ${first.toolId}, and ${failed(first)}: since the change it fails far more often than before.`
          : first.tookMs !== null
            ? `The agent called ${first.toolId}, and waited ${formatDuration(first.tookMs)}: since the change it is far slower than before.`
            : null
        : null;
    case "run_no_answer":
      return calls.length > 0
        ? `The agent made ${calls.length} tool calls in this run, and the run ended without an answer and without an error.`
        : "The run ended without an answer and without an error.";
    case "answer_truncated":
      return "The model stopped at its output limit, so its answer was cut.";
    case "context_growth":
      return calls.length > 0
        ? `The agent made ${calls.length} tool calls while each step sent more input than the one before.`
        : "Each step of this run sent more input than the one before.";
    case "hidden_error":
      return first
        ? `The agent called ${first.toolId}, which reported success while its result opened with an error, and the agent went on.`
        : null;
    case "fixed_call":
      return first
        ? `The run's only tool call was ${first.toolId}, with a model call before it and one after.`
        : null;
    case "costlier_model":
      return "This run of the task used the costlier of the two models the task runs on.";
    case "never_works":
      return first
        ? `The agent called ${first.toolId}, and ${failed(first)}, as every call of it did in the window.`
        : null;
    case "time_limit_cut":
      return "This run stopped at the time limit while it was still working.";
    case "tool_pending":
      return "The model asked for a tool, and the run stopped before the tool started. No answer came.";
    case "empty_answer":
      return "The model ended its turn with no visible text, so the person got an empty answer.";
    case "chained_calls":
      return calls.length >= 2
        ? `The agent called ${calls[0]!.toolId} and then ${calls[1]!.toolId}, with one model call between them.`
        : null;
  }
}
