import { type FrictionMove, issueFriction } from "@/lib/views/health/task-issues/gain";
import type { TaskIssuesReport } from "@/lib/views/health/task-issues/load";
import type { Fix, FixesModel } from "./types";

/**
 * The friction a fix takes away: the share of tasks completed only after friction, now and with
 * the fix's issues gone. Only for a fix whose issue slowed tasks down (`task-issues/`), and at
 * most what the change can do, as its savings are. Pure.
 */

/** The session issues a fix resolves, as task issues name them. */
const issueIdsOf = (fix: Pick<Fix, "issues">): string[] =>
  fix.issues.flatMap((issue) => (issue.problemId ? [issue.problemId] : []));

/** Whether any open fix resolves a session issue: without one there are no tasks to match. */
export const needsFriction = (model: Pick<FixesModel, "open">): boolean =>
  model.open.some((fix) => issueIdsOf(fix).length > 0);

/** The model with each open fix's friction; a fix that moves none is unchanged. */
export function withFriction(
  model: FixesModel,
  report: Pick<TaskIssuesReport, "tasks" | "matched"> | null,
): FixesModel {
  if (!report) return model;
  return {
    ...model,
    open: model.open.map((fix) => {
      const ids = issueIdsOf(fix);
      const friction =
        ids.length > 0 ? issueFriction(report.tasks, report.matched, new Set(ids)) : null;
      return friction ? { ...fix, friction } : fix;
    }),
  };
}

/** "Friction from 7.9% to 6.5% of tasks", for a screen reader and MCP. */
export const frictionText = ({ from, to }: FrictionMove): string =>
  `Friction from ${from} to ${to} of tasks`;
