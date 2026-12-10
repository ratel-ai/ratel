import type { IssueFinding } from "./store";

/**
 * What of an issue judge's finding the list and the Panel may show (RC-2068). Pure, and safe in a
 * client bundle. Only a finding whose cause passed its check on the traces is shown: a Hypothesis,
 * an unclear verdict or a cause with no counts shows nothing written by a model.
 */

/** What the check of a cause found: answered and yes, with the issue and without it. */
export interface CheckCounts {
  withAnswered: number;
  withYes: number;
  withoutAnswered: number;
  withoutYes: number;
}

/** "true in 17 of 20 sessions with the issue, 2 of 20 without". */
export function checkSentence(counts: CheckCounts): string {
  return `true in ${counts.withYes} of ${counts.withAnswered} sessions with the issue, ${counts.withoutYes} of ${counts.withoutAnswered} without`;
}

/** The mark on every word a model wrote that the page shows. */
export const FINDING_MARK = "Written by Ratel's agent, checked on your traces";

/** The mark on what a Project Agent investigation found and the check passed (`sessionIssueAgent`). */
export const AGENT_FINDING_MARK = "Found by Ratel's agent, checked on your traces";
/** The link from an agent finding to its thread. */
export const INVESTIGATION_LINK = "See the investigation";

/** A finding the page may show: a real issue whose cause passed its check. */
export interface ShownFinding {
  problem: string;
  cause: string;
  counts: CheckCounts;
  fix: { what: string; steps: string[] } | null;
  /** The investigation's thread, when Ratel's agent found it: the Panel links to it. */
  agentThreadId?: string;
}

/**
 * The Agent tab on an investigation's thread, as `agentHref` (lib/agents/paths) builds it; spelled
 * here because views sit below the agents layer (a test pins the two together).
 */
export const investigationHref = (projectId: string, threadId: string): string =>
  `/project/${projectId}/agent?thread=${threadId}`;

/** The mark of a shown finding: the agent's, or the judge's. */
export const findingMark = (finding: Pick<ShownFinding, "agentThreadId">): string =>
  finding.agentThreadId ? AGENT_FINDING_MARK : FINDING_MARK;

/** The words of the mark, its investigation link included, as the Panel's limit counts them. */
export const findingMarkWords = (finding: Pick<ShownFinding, "agentThreadId">): number =>
  wordCount(findingMark(finding)) + (finding.agentThreadId ? wordCount(INVESTIGATION_LINK) : 0);

const COUNT_KEYS = ["withAnswered", "withYes", "withoutAnswered", "withoutYes"] as const;

/** The stored counts, when all four are whole numbers. */
export function checkCountsOf(
  stored: Readonly<Record<string, number>> | null | undefined,
): CheckCounts | null {
  if (!stored) return null;
  const value = (key: (typeof COUNT_KEYS)[number]): number | null => {
    const one = stored[key];
    return typeof one === "number" && Number.isInteger(one) && one >= 0 ? one : null;
  };
  const [withAnswered, withYes, withoutAnswered, withoutYes] = COUNT_KEYS.map(value);
  if (withAnswered == null || withYes == null || withoutAnswered == null || withoutYes == null)
    return null;
  return { withAnswered, withYes, withoutAnswered, withoutYes };
}

/** The part of a finding the page may show; null for any finding that did not pass its check. */
export function shownFinding(
  finding: Pick<IssueFinding, "showCause" | "problem" | "cause" | "checkCounts" | "fix"> &
    Partial<Pick<IssueFinding, "source" | "threadId">>,
): ShownFinding | null {
  if (!finding.showCause || !finding.cause) return null;
  const counts = checkCountsOf(finding.checkCounts);
  if (!counts) return null;
  return {
    problem: finding.problem,
    cause: finding.cause,
    counts,
    fix: finding.fix,
    ...(finding.source === "agent" && finding.threadId ? { agentThreadId: finding.threadId } : {}),
  };
}

/** A row the rules list "To look at": a pattern held back for want of a cause, or a Hypothesis. */
export function isLookAtRow(row: {
  tier?: string;
  metrics?: Readonly<Record<string, unknown>>;
}): boolean {
  return row.tier === "hypothesis" || row.metrics?.lookAt === true;
}

/** The first `max` words of a text, with "…" when it was cut. */
export function clipWords(text: string, max: number): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length <= max) return words.join(" ");
  return `${words
    .slice(0, Math.max(1, max))
    .join(" ")
    .replace(/[.,;:]$/, "")}…`;
}

/** The words of a text, as the Panel's word limit counts them. */
export const wordCount = (text: string): number => text.trim().split(/\s+/).filter(Boolean).length;
