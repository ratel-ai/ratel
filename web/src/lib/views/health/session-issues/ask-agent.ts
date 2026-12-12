import {
  PROBLEM_KIND_LABELS,
  problemLabel,
  problemSummary,
} from "@/lib/readings/trace-problems/copy";
import type { Problem } from "@/lib/readings/trace-problems/types";
import { checkSentence } from "../issue-judge/shown";
import type { IssueRow } from "./page-model";

/** Sessions named in the question at most: the agent reads more through its own tools. */
const ASK_SESSIONS = 3;

/**
 * "Ask the agent about this issue": the question the Project Agent is opened with, the issue's id
 * and facts filled in, so it can read the issue's sessions through its own tools. What the issue
 * judge proved is named as the agent's own finding, never as a fact. Deterministic.
 */
export function askAboutIssueText(issue: IssueRow): string {
  const label = problemLabel(issue as Problem) || PROBLEM_KIND_LABELS[issue.kind];
  const lines = [
    `Tell me about the session issue "${label}" (id ${issue.id}) on the Session issues page.`,
    `What happened: ${problemSummary(issue as Problem)}`,
    `It shows in ${issue.sessions} ${issue.sessions === 1 ? "session" : "sessions"}, ${issue.calls} ${issue.calls === 1 ? "call" : "calls"}${issue.toolIds.length > 0 ? `, tools: ${issue.toolIds.join(", ")}` : ""}.`,
  ];
  const sessions = issue.examples.slice(0, ASK_SESSIONS).map((example) => example.sessionId);
  if (sessions.length > 0) lines.push(`Sessions with it: ${sessions.join(", ")}.`);
  if (issue.finding) {
    lines.push(
      `Your earlier finding: ${issue.finding.cause} (${checkSentence(issue.finding.counts)}).`,
    );
    if (issue.finding.fix) lines.push(`Its fix: ${issue.finding.fix.what}`);
  }
  lines.push("Read a few of its sessions: what causes it, and what should we change?");
  return lines.join("\n");
}
