import { driverFromMetrics, timeToolsOf } from "@/lib/readings/trace-problems/cause-copy";
import { runCost, taskWords } from "@/lib/readings/trace-problems/copy";
import { causeProof, controlHolds } from "@/lib/readings/trace-problems/proof";
import type { ProblemMetric } from "@/lib/readings/trace-problems/types";
import type { CodeFreeFix } from "./code-free";
import type { SessionIssueInput } from "./session-issues";

/**
 * The fixes named from an issue's cause (`readings/trace-problems/causes.ts`),
 * for the changes a cause states in full without the customer's code: a
 * limit to raise or set where answers are cut, a page size for the tool whose
 * results keep the context growing, a cap on calls or a longer time limit
 * where runs stop at the limit without an answer, an error status for a
 * tool that returns its failures as ok results, a call the agent's code makes
 * itself where the model call before it decides nothing, one tool for two
 * calls that always follow each other through one model call, and the cheaper
 * model for a task whose runs on it end no worse.
 *
 * Only at the tiers that show a cause (Supported, Verified): a stored row
 * without a tier (written before it was kept) or at Hypothesis has no fix.
 * "Ended without an answer" carries its driver in its own facts
 * (`detect-run.ts`); its fix needs the driver and runs stopped at the limit.
 * Every fix says how large it is, how to take it back, and the number that
 * should drop, and carries its proof (`causeProof`): where the fixed state
 * already holds in the project's own traces. A change no trace can show (a
 * longer time limit: no run passes the limit) is never a step of a fix; it is
 * said apart, as not provable. Without a proof there is no fix, and the issue
 * stays an issue. Shown with proven fixes only. Pure.
 */

/** How much of a repeated-call row the fix covers: its calls sent again after an answer, of every call after the first of each run. */
function coveredOf(again: number, issue: Pick<SessionIssueInput, "calls" | "occurrences">): string {
  const after = issue.calls - issue.occurrences;
  return after > again
    ? ` The fix covers these ${count(again)} of the row's ${count(after)} calls after the first of each run; the others are not proven repeats.`
    : "";
}

type Issue = Pick<
  SessionIssueInput,
  "kind" | "toolIds" | "occurrences" | "calls" | "sessions" | "metrics" | "windowDays"
>;

const count = (n: number): string => Math.round(n).toLocaleString("en-US");
const plural = (n: number, one: string): string =>
  `${count(n)} ${Math.round(n) === 1 ? one : `${one}s`}`;
const num = (value: ProblemMetric | undefined): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;
const text = (value: ProblemMetric | undefined): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

function duration(ms: number): string {
  if (ms < 60_000) return `${Math.round(ms / 1_000).toLocaleString("en-US")} s`;
  if (ms < 3_600_000) return `${(Math.round(ms / 6_000) / 10).toLocaleString("en-US")} min`;
  return `${(Math.round(ms / 360_000) / 10).toLocaleString("en-US")} h`;
}

/** "over the last 14 days", over the days the issue's window covers. */
function overDays(issue: Issue): string {
  const covered =
    typeof issue.metrics.coveredDays === "number" && issue.metrics.coveredDays > 0
      ? Math.min(issue.metrics.coveredDays, issue.windowDays)
      : issue.windowDays;
  return `over the last ${plural(covered, "day")}`;
}

/** Whether the stored tier shows a cause: Supported or Verified. */
function shown(issue: Issue): boolean {
  return issue.metrics.tier === "supported" || issue.metrics.tier === "verified";
}

/** Where a cut answer's cause puts the limit, in words; null for a cause that names no place to change. */
function cutWhere(issue: Issue): string | null {
  const m = issue.metrics;
  switch (m.causeKind) {
    case "model":
      return text(m.causeValue) ? `for ${text(m.causeValue)}` : null;
    case "segment":
      return text(m.causeValue) ? `in ${text(m.causeValue)}` : null;
    case "before":
    case "tool":
      return text(m.causeTool) ? `for the answer after ${text(m.causeTool)}` : null;
    case "input":
      return num(m.causeCalls) > 0
        ? `for model calls that read ${count(num(m.causeCalls))} tokens or more`
        : null;
    default:
      return null;
  }
}

/** The tool a growing context's cause names; null for a cause that is not one tool. */
function growthTool(issue: Issue): string | null {
  const m = issue.metrics;
  return m.causeKind === "tool" ||
    m.causeKind === "tool_calls" ||
    m.causeKind === "tool_count" ||
    m.causeKind === "before"
    ? text(m.causeTool)
    : null;
}

/** What a model step costs at the median: "1,800 tokens and 2 s at the median". */
function stepWords(m: Issue["metrics"]): string {
  const time = num(m.stepMs) > 0 ? ` and ${duration(num(m.stepMs))}` : "";
  return `${count(num(m.stepTokens))} tokens${time} at the median`;
}

const share = (value: number): string => `${Math.round(value * 100)}%`;
const rateOf = (tally: { hit: number; runs: number }): string => {
  const value = tally.runs > 0 ? (100 * tally.hit) / tally.runs : 0;
  return `${value >= 10 || value === 0 ? Math.round(value) : value.toFixed(1)}%`;
};

/**
 * "Ended without an answer" where time is the cause: a budget of tool time a
 * run, under which runs answer. It names the tools the time goes to. A cap on
 * calls is a step only where the driver's own control holds. No fix where the
 * time is a wait for a person or a sub-agent: no tool of the project is slow.
 */
function timeFix(
  issue: Issue,
  name: (id: string) => string,
  limitMs: number,
  atLimit: number,
): CodeFreeFix | null {
  const m = issue.metrics;
  const budget = num(m.causeCalls);
  const tools = timeToolsOf(m);
  const top = tools[0];
  if (!shown(issue) || !(budget > 0) || !top || top.waits) return null;
  const second = tools[1];
  const driver = driverFromMetrics(m);
  const cap =
    driver && (driver.calls ?? 0) > 1 && controlHolds(driver)
      ? `Or stop the agent at ${count(driver.calls! - 1)} tool calls${driver.toolId ? ` in a run that calls ${name(driver.toolId)}` : " a run"}: under that, ${rateOf(driver.without)} of ${count(driver.without.runs)} runs end without an answer.`
      : null;
  return {
    kind: "limit",
    suggestion: {
      what: `Keep the tool time of a run under ${duration(budget)}, so it ends before its time limit of ${duration(limitMs)}.`,
      steps: [
        `Start with ${name(top.toolId)}: it takes ${share(top.share)} of the tool time in the runs that stop${second && !second.waits ? `, and ${name(second.toolId)} takes ${share(second.share)}` : ""}.`,
        `Give a run a budget of ${duration(budget)} of tool time. When it is used, have the agent answer with what it has.`,
        ...(cap ? [cap] : []),
      ],
      rule: "A run stopped at its limit returns nothing. A run that stops its tool calls early can still answer with what it found.",
      watch: `Runs that end without an answer: ${count(num(m.noAnswerRuns))} of ${count(num(m.runs))} ${overDays(issue)}; ${plural(atLimit, "run")} stopped at ${duration(limitMs)}.${
        // Read with coverage: how many of them this budget reaches.
        typeof m.causeCovers === "number"
          ? ` The budget covers ${count(m.causeCovers)} of the ${count(num(m.noAnswerRuns))} runs.`
          : ""
      }`,
      basis: "cause",
      size: "parameter",
      undo: "Remove the budget.",
      unproven: [
        `Raising the time limit: no run passes ${duration(limitMs)}, so the traces do not show whether a longer run would answer.`,
        "Answering first and finishing the slow steps in the background: no run here does it.",
        `Making ${name(top.toolId)} faster: the traces show how long it takes, not how fast it could be.`,
        "What the agent answers when it stops early: the traces show that such runs answer, not what they say.",
      ],
    },
  };
}

/** The fix an issue's cause names in full, with its proof; null when it names none, when its tier shows no cause, or when no trace proves it. */
export function causeFix(
  issue: Issue,
  name: (id: string) => string = (id) => id,
): CodeFreeFix | null {
  const fix = named(issue, name);
  if (!fix) return null;
  const proof = causeProof(issue);
  return proof ? { ...fix, suggestion: { ...fix.suggestion, proof: proof.text } } : null;
}

function named(issue: Issue, name: (id: string) => string = (id) => id): CodeFreeFix | null {
  const m = issue.metrics;
  switch (issue.kind) {
    case "hidden_error": {
      const toolId = issue.toolIds[0];
      if (!toolId || !shown(issue)) return null;
      const tool = name(toolId);
      return {
        kind: "fail-clearly",
        suggestion: {
          what: `Make ${tool} mark a failed result as an error, not as ok.`,
          steps: [
            `Where ${tool} returns the text of a failure, set the result's error status (isError, or your framework's equal).`,
            "Keep the message as it is: the agent reads it either way.",
          ],
          rule: "A result that says it failed should be marked as failed. Then the agent, and your traces, see the failure instead of reading it as data.",
          watch: `Calls of ${tool} that returned an error marked as ok: ${count(issue.calls)} in ${plural(issue.sessions, "session")} ${overDays(issue)}.`,
          basis: "cause",
          size: "error_text",
          undo: `Return ${tool}'s failures as ok results again.`,
        },
      };
    }
    case "answer_truncated": {
      const where = shown(issue) ? cutWhere(issue) : null;
      if (!where) return null;
      return {
        kind: "limit",
        suggestion: {
          what: `Raise the output token limit ${where}, or ask for a shorter answer there.`,
          steps: [
            `Raise the output token limit ${where}.`,
            "Or add one line to the instructions there: keep the answer short, and split a long one into parts.",
          ],
          rule: "An answer cut at the limit is lost: the agent asks again, or goes on with half an answer.",
          watch: `Answers cut at the output limit: ${count(issue.calls)} in ${plural(issue.sessions, "session")} ${overDays(issue)}.`,
          basis: "cause",
          size: "parameter",
          undo: "Set the output limit back to its value before, or remove the line.",
        },
      };
    }
    case "context_growth": {
      const toolId = shown(issue) ? growthTool(issue) : null;
      if (!toolId) return null;
      const tool = name(toolId);
      return {
        kind: "limit",
        suggestion: {
          what: `Cap or page what ${tool} returns, so each result adds less to the context.`,
          steps: [
            `Give ${tool} a limit or a page size, and return the first page with a way to ask for more.`,
            `Say the limit in ${tool}'s description, so the agent asks for the next page only when it needs it.`,
          ],
          rule: "A result stays in the context: every later model call in the run reads it again.",
          watch: `Runs whose context keeps growing: ${count(issue.occurrences)} in ${plural(issue.sessions, "session")} ${overDays(issue)}.`,
          basis: "cause",
          size: "parameter",
          undo: `Remove the limit from ${tool}.`,
        },
      };
    }
    case "run_no_answer": {
      const limitMs = num(m.limitMs);
      const atLimit = num(m.atLimit);
      if (!(limitMs > 0) || !(atLimit > 0)) return null;
      // Time is the cause: the fix is a budget of tool time, with the tools that take it.
      if (m.causeKind === "tool_time") return timeFix(issue, name, limitMs, atLimit);
      if (!text(m.driverKind)) return null;
      const tool = text(m.driverTool) ? name(text(m.driverTool)!) : null;
      const calls = num(m.driverCalls);
      const scope = tool ? `In runs that call ${tool}, keep` : "Keep";
      return {
        kind: "limit",
        suggestion: {
          what:
            calls > 1
              ? `${scope} the run under ${count(calls)} tool calls, so it ends before its time limit of ${duration(limitMs)}.`
              : `Keep the calls of ${tool ?? "tools"} a run makes low enough to end before its time limit of ${duration(limitMs)}.`,
          steps: [
            calls > 1
              ? `Stop the agent at ${count(calls - 1)} tool calls${tool ? ` in a run that calls ${tool}` : " a run"}, and have it answer with what it has.`
              : `Set a maximum on the calls of ${tool ?? "tools"} a run makes, and have the agent answer with what it has at that point.`,
            `Watch the runs that stop at ${duration(limitMs)}: ${plural(atLimit, "run")} without an answer did.`,
          ],
          rule: "A run stopped at its limit returns nothing. A cap on calls lets the agent answer with what it found.",
          watch: `Runs that end without an answer: ${count(num(m.noAnswerRuns))} of ${count(num(m.runs))} ${overDays(issue)}.`,
          basis: "cause",
          size: "parameter",
          undo: "Remove the maximum.",
          unproven: [
            `Raising the time limit: no run passes ${duration(limitMs)}, so the traces do not show whether a longer run would answer.`,
            "Answering first and finishing the slow steps in the background: no run here does it.",
            "What the agent answers when it stops early: the traces show that such runs answer, not what they say.",
          ],
        },
      };
    }
    case "costlier_model": {
      const model = text(m.model);
      const cheaper = text(m.cheaperModel);
      if (!model || !cheaper || !shown(issue)) return null;
      const task = taskWords(m);
      const segment = text(m.segment);
      return {
        kind: "model",
        suggestion: {
          what: `Run ${task} on ${cheaper} instead of ${model}.`,
          steps: [
            `Set ${cheaper} as the model for this task${segment ? ` in ${segment}` : ""}.`,
            "Switch a part of its runs first, and read a few of their answers.",
          ],
          rule: "A model is chosen for a task. Where a cheaper one ends the task's runs no worse, the costlier one is paid for nothing the traces show.",
          watch: `Runs of this task on ${model}: ${count(num(m.modelRuns))} ${overDays(issue)}, at ${runCost(num(m.costPerRun))} a run; on ${cheaper}, ${runCost(num(m.cheaperCostPerRun))}.`,
          basis: "cause",
          size: "parameter",
          undo: `Set ${model} for the task again.`,
          unproven: [
            "How good the answers are: the traces show whether a run failed, ended without an answer, hit tool errors and how many model calls it took, not what it said.",
            "Whether the two models get the same kind of work: the first model call reads about as much on both, and the traces do not show what was asked.",
          ],
        },
      };
    }
    case "fixed_call": {
      // Only where the model chooses neither the runs nor the arguments (`fixed-steps.ts`).
      const toolId = issue.toolIds[0];
      if (!toolId || !shown(issue) || m.fixedDecision !== true) return null;
      const tool = name(toolId);
      const segment = text(m.scopeSegment);
      const others = num(m.scopeRuns) - num(m.scopeFixedRuns);
      return {
        kind: "direct",
        suggestion: {
          what: `${segment ? `In ${segment}, call` : "Call"} ${tool} from your code when a run starts, without the model call before it.`,
          steps: [
            `Call ${tool} with the arguments it gets today: ${count(num(m.sameArgsRuns))} of ${count(num(m.hashedRuns))} of these runs send the same ones.`,
            "Give its result to the model with the run's input, so the model call after it answers as it does now.",
          ],
          rule: "A model call that always makes the same call with the same arguments decides nothing. Make that call in code, and keep the model for the answer.",
          watch: `Runs that pay a model call to make one call of ${tool}: ${count(num(m.fixedRuns))} of ${count(num(m.runs))} ${overDays(issue)}; that model call takes ${stepWords(m)}.`,
          basis: "cause",
          undo: `Let the model make the call of ${tool} again.`,
          unproven: [
            ...(others > 0
              ? [
                  `How to tell the other ${plural(others, "run")}${segment ? ` of ${segment}` : ""} apart before a run starts: they do something else, and the traces do not show why.`,
                ]
              : []),
            "Whether the model call before it also writes text someone reads: the traces show the call it makes, not its text.",
          ],
        },
      };
    }
    case "chained_calls": {
      const [firstId, secondId] = issue.toolIds;
      if (!firstId || !secondId || !shown(issue)) return null;
      const first = name(firstId);
      const second = name(secondId);
      const fixedArgs = m.secondFixedArgs === true;
      return {
        kind: "combine",
        suggestion: {
          what: `Add one tool that runs ${first} and then ${second}, so the model call between them is not needed.`,
          steps: [
            fixedArgs
              ? `Build one tool that calls ${first}, then ${second}. ${second} gets the same arguments every time, so the new tool takes ${first}'s input alone.`
              : `Build one tool that calls ${first}, then ${second}. It takes ${first}'s input, and what ${second} needs that ${first}'s result does not hold.`,
            `Say in its description that it does both, and keep ${first} and ${second} for a call that needs one alone.`,
          ],
          rule: "Two calls that always follow each other are one job. The model call between them reads the whole context again to decide nothing.",
          watch: `Model calls between ${first} and ${second}: ${count(num(m.chainedCalls))} in ${plural(issue.sessions, "session")} ${overDays(issue)}; each takes ${stepWords(m)}.`,
          basis: "cause",
          undo: `Remove the new tool; ${first} and ${second} work as before.`,
          unproven: [
            ...(fixedArgs
              ? []
              : [
                  `That ${second}'s input comes from ${first}'s result: the traces show the order of the calls, not what the model passes between them.`,
                ]),
            "Whether the model call between them also writes text someone reads: the traces show the call it makes, not its text.",
          ],
        },
      };
    }
    case "repeated_call": {
      // Read with coverage (`repeats.ts`): sent again with the same arguments after the same call had returned.
      const toolId = issue.toolIds[0];
      const again = num(m.sameArgsAfterAnswer);
      if (!toolId || !shown(issue) || !(again > 0)) return null;
      const tool = name(toolId);
      return {
        kind: "enrich",
        suggestion: {
          what: `Return the earlier result of ${tool}, or say in its result that the agent already has it.`,
          steps: [
            `Cache ${tool}'s result by its arguments for the session, and return it when the same arguments come again.`,
            `Or end ${tool}'s result with one line that says the agent can use it again without calling.`,
          ],
          rule: "A call sent again with the same arguments after it returned gets the same answer, and pays for the call again.",
          watch: `Calls of ${tool} sent again with the same arguments after it returned: ${count(again)} in ${plural(issue.sessions, "session")} ${overDays(issue)}, ${duration(num(m.repeatedMs))} in all.${coveredOf(again, issue)}`,
          basis: "cause",
          undo: `Remove the cache or the line from ${tool}.`,
          unproven: [
            `Whether ${tool}'s answer could change between the two calls: the traces show the same arguments, not the same answer.`,
          ],
        },
      };
    }
    case "never_works": {
      // No call of the tool worked (`never-works.ts`): the waste needs no comparison to be proven.
      const toolId = issue.toolIds[0];
      if (!toolId || !shown(issue)) return null;
      const tool = name(toolId);
      return {
        kind: "retire",
        suggestion: {
          what: `Make ${tool}'s calls work, or remove it from the agent until they do.`,
          steps: [
            `Find why its calls fail and fix that first (a login, a key, a path or its service): ${plural(num(m.failures), "call")} failed, none worked. Its error message is on the issue.`,
            `If the agent does not need ${tool}, take it out of the agent's tools.`,
          ],
          rule: "A tool that never works costs a call, its wait and a model step each time, and gives the agent nothing.",
          watch: `Failed calls of ${tool}: ${count(num(m.failures))} in ${plural(issue.sessions, "session")} ${overDays(issue)}; ${count(num(m.endedSessions))} of them ended on it.`,
          basis: "cause",
          undo: `Add ${tool} back to the agent's tools.`,
          unproven: [
            `What the agent does without ${tool}: the traces show that its calls failed, not what the agent would do in their place.`,
          ],
        },
      };
    }
    default:
      return null;
  }
}
