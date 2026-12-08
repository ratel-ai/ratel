import { causeProof } from "@/lib/readings/trace-problems/proof";
import type { ProblemMetric } from "@/lib/readings/trace-problems/types";
import type { CodeFreeFix } from "./code-free";
import type { SessionIssueInput } from "./session-issues";

/**
 * The fixes named from an issue's cause (`readings/trace-problems/causes.ts`),
 * for the changes a cause states in full without the customer's code: a
 * limit to raise or set where answers are cut, a page size for the tool whose
 * results keep the context growing, a cap on calls or a longer time limit
 * where runs stop at the limit without an answer, and an error status for a
 * tool that returns its failures as ok results.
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
      if (!(limitMs > 0) || !(atLimit > 0) || !text(m.driverKind)) return null;
      const tool = text(m.driverTool) ? name(text(m.driverTool)!) : null;
      const calls = num(m.driverCalls);
      const what = tool ? `calls of ${tool}` : "tool calls";
      return {
        kind: "limit",
        suggestion: {
          what:
            calls > 1
              ? `Keep a run under ${count(calls)} ${what}, so it ends before its time limit of ${duration(limitMs)}.`
              : `Keep the ${what} of a run low enough to end before its time limit of ${duration(limitMs)}.`,
          steps: [
            calls > 1
              ? `Stop the agent at ${count(calls - 1)} ${what} a run, and have it answer with what it has.`
              : `Set a maximum on the ${what} a run makes, and have the agent answer with what it has at that point.`,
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
    default:
      return null;
  }
}
