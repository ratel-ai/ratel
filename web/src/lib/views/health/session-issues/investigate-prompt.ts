import {
  PROBLEM_KIND_LABELS,
  problemLabel,
  problemSummary,
} from "@/lib/readings/trace-problems/copy";
import type { IssueEvidence } from "@/lib/readings/trace-problems/evidence";
import type { Problem } from "@/lib/readings/trace-problems/types";
import { targetValue } from "@/lib/views/fixes/target-format";

/**
 * "Copy for your coding agent": an issue as a prompt for an agent that can read
 * the customer's code. Ratel sees what happened and not the code, so the prompt
 * carries the evidence and asks for the cause; it never states a change. The
 * failure may be wanted (a check the agent is meant to pass) or already
 * handled, and the prompt says so. Deterministic.
 */
export function investigatePrompt(
  issue: Pick<
    Problem,
    "kind" | "toolIds" | "occurrences" | "calls" | "sessions" | "metrics" | "error" | "examples"
  > & { evidence?: IssueEvidence },
  proof: string | null = null,
): string {
  const full = issue as Problem;
  const lines = [
    `Investigate an issue Ratel found in this agent's traces: ${problemLabel(full) || PROBLEM_KIND_LABELS[issue.kind]}.`,
    "",
    "## What happened",
    problemSummary(full),
  ];
  if (issue.toolIds.length > 0) lines.push(`Tools: ${issue.toolIds.join(", ")}`);
  const evidence = issue.evidence;
  if (evidence) {
    lines.push(
      "",
      "## Evidence from the traces",
      `- Where: ${evidence.scope}`,
      `- What it cost: ${evidence.effect}`,
      `- What the traces show: ${evidence.cause}`,
      `- Compared with: ${evidence.control}`,
    );
    if (proof)
      lines.push(`- Where it works today: ${proof} This is a correlation, not proof of the cause.`);
  }
  if (issue.examples.length > 0)
    lines.push(
      "",
      "## Sessions to read",
      ...issue.examples.map((example) => `- ${example.sessionId}`),
    );
  lines.push(
    "",
    "## What to do",
    "1. Find the cause in the code. Ratel has not seen the code, so treat the evidence as a lead and not as the cause.",
    "2. Check whether the failure is wanted (a check, a limit or a permission the agent is meant to meet) or already handled. If it is, say so and change nothing.",
    "3. If there is something to fix, make the smallest change that can be undone, and say how to undo it. Never make a tool skip a check, and never retry a call that is not safe to repeat.",
  );
  if (evidence)
    lines.push(
      "",
      "## Number to watch",
      `${evidence.target.measure}: ${targetValue(evidence.target.now, evidence.target.unit)} now. Ratel reads it again from the traces.`,
    );
  return lines.join("\n");
}
