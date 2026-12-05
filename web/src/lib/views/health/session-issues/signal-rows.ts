import type { ProblemGroup } from "@/lib/readings/trace-problems/groups";

/**
 * Agent health's own issues as rows of the Session issues list. This file
 * holds the shapes the list and the Panel take; reading Agent health's open
 * issues into them lands with the session fixes, so until then the page lists
 * the session issues alone.
 */

/** One issue of Agent health as a row of the Session issues list. */
export interface HealthIssueRow {
  /** `health:<issue id>`: apart from every session issue's id. */
  id: string;
  signalId: string;
  kind: string;
  /** Three to six plain words, as Agent health titles it. */
  title: string;
  group: ProblemGroup;
  /** The claim with its numbers, and what it costs today. */
  claim: string;
  cost: string;
  /** How many times it was counted. */
  times: number;
  toolIds: readonly string[];
  /** The issue on Agent health. */
  href: string;
}

/** An issue of Agent health that a session issue already tells, named in that issue's Panel. */
export interface HealthMatch {
  signalId: string;
  title: string;
  href: string;
}

export interface HealthIssueRows {
  /** Agent health's issues no session issue tells, worst first as Agent health orders them. */
  rows: HealthIssueRow[];
  /** By session issue id: the issues of Agent health it tells too. */
  matched: Record<string, HealthMatch[]>;
}

/** How many of the rows each group holds. */
export function healthGroupCounts(
  rows: readonly HealthIssueRow[],
): Partial<Record<ProblemGroup, number>> {
  const counts: Partial<Record<ProblemGroup, number>> = {};
  for (const row of rows) counts[row.group] = (counts[row.group] ?? 0) + 1;
  return counts;
}
