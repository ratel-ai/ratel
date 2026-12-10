import type { ProblemGroup } from "@/lib/readings/trace-problems/groups";
import type { ShownFinding } from "./shown";

/**
 * An issue Ratel's agent found in a sweep and a count over the runs proved (RC-2081), as the
 * Session issues list shows it (`sessionIssueAgent`): from storage, under its group, not counted
 * in calls and outside the Pareto sentence, with no cause and no fix until its investigation's
 * cause passes its check. Pure, and safe in a client bundle.
 */
export interface FoundIssueRow {
  /** `agent_found:<proposal id>`, as the archive and the investigations name it. */
  id: string;
  kind: "agent_found";
  subjectKey: string;
  /** The agent's own words. */
  title: string;
  problem: string;
  group: ProblemGroup;
  /** Runs its question is true of, and runs it was answered for. */
  yes: number;
  asked: number;
  /** Up to five of its sessions, newest first. */
  sessionIds: readonly string[];
  lastSeenAt: string;
  /** ISO time it was archived; null when it is listed. */
  archivedAt: string | null;
  /** Its investigation's finding, only once its cause passed its check. */
  finding: ShownFinding | null;
}

/** The stored kind of an issue Ratel's agent found (`find.ts`): no rule's to miss or resolve. */
export const FOUND_ISSUE_KIND = "agent_found" as const;

/** "Found by Ratel's agent in 7 of 40 runs". */
export const foundByAgent = (yes: number, asked: number): string =>
  `Found by Ratel's agent in ${yes} of ${asked} ${asked === 1 ? "run" : "runs"}`;
