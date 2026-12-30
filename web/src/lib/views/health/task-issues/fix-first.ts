import { healthPeekHref } from "@/lib/views/health/session-issues/paths";
import { gainText, type IssueGain, issueGain } from "./gain";
import type { TaskIssuesReport } from "./load";
import { issueTitles } from "./view";

/**
 * What to fix first: the fewest issues that failed at least 80% of the failed
 * tasks, and what fixing all of them can gain. A task has one main issue at
 * most, so the issues with the most failed tasks are the fewest that cover a
 * share, and their tasks add up. The gain is read over all their tasks
 * together, never by adding gains. Pure.
 */

/** The share of the failed tasks to cover, in [0, 1]. */
export const FIX_FIRST_SHARE = 0.8;
/** The message names no more issues than this. */
export const FIX_FIRST_ISSUES = 5;

export interface FixFirstIssue {
  id: string;
  title: string;
  /** Tasks not completed because of it. */
  failed: number;
  /** Agent health on the same window, with the issue's panel open. */
  href: string;
}

export interface FixFirst {
  /** Most failed tasks first. */
  issues: readonly FixFirstIssue[];
  /** The window's failed tasks. */
  failed: number;
  /** Those these issues failed. */
  covered: number;
  /** covered ÷ failed, in [0, 1]. */
  share: number;
  /** Whether they cover `FIX_FIRST_SHARE`. */
  reached: boolean;
  gain: IssueGain | null;
  /** The message, in two sentences at most. */
  text: string;
}

/** Null when no task failed, or no listed issue failed one. */
export function fixFirst(
  report: Pick<
    TaskIssuesReport,
    "projectId" | "windowDays" | "tasks" | "matched" | "counts" | "issues" | "abilities" | "mayRead"
  >,
): FixFirst | null {
  const { failed } = report.counts;
  if (failed === 0) return null;
  const titles = issueTitles(report);
  const ranked = [...report.counts.issues]
    .map(([id, own]) => ({ id, title: titles.get(id) ?? id, failed: own.failed.length }))
    .filter((issue) => issue.failed > 0)
    .sort((a, b) => b.failed - a.failed || a.title.localeCompare(b.title));
  const issues: FixFirstIssue[] = [];
  let covered = 0;
  for (const issue of ranked.slice(0, FIX_FIRST_ISSUES)) {
    if (covered / failed >= FIX_FIRST_SHARE) break;
    issues.push({
      ...issue,
      href: healthPeekHref(report.projectId, report.windowDays, issue.id),
    });
    covered += issue.failed;
  }
  if (issues.length === 0) return null;
  const share = covered / failed;
  const reached = share >= FIX_FIRST_SHARE;
  const gain = issueGain(report.tasks, report.matched, new Set(issues.map(({ id }) => id)));
  const lead = leadText({ issues: issues.length, share, reached });
  return {
    issues,
    failed,
    covered,
    share,
    reached,
    gain,
    text: gain ? `${lead} ${gainText(gain)}` : lead,
  };
}

function leadText(of: { issues: number; share: number; reached: boolean }): string {
  if (of.reached)
    return `Fix ${of.issues} ${of.issues === 1 ? "problem" : "problems"} to solve ${Math.round(of.share * 100)}% of failed tasks.`;
  // Rounded down, so a share under 80% never reads as 80%.
  const share = `${Math.floor(of.share * 100)}% of failed tasks`;
  return of.issues === 1
    ? `The biggest problem covers ${share}.`
    : `The ${of.issues} biggest problems cover ${share}.`;
}
