import { round } from "@/lib/mcp/serialize";
import type { Organization } from "@/lib/platform/organizations";
import type { WindowDays } from "@/lib/readings/trace-signals/view";
import { healthPeekHref } from "@/lib/views/health/session-issues/paths";
import { fixFirst } from "@/lib/views/health/task-issues/fix-first";
import {
  gainText,
  type IssueGain,
  issueGain,
  measuredText,
} from "@/lib/views/health/task-issues/gain";
import type { TaskIssuesReport } from "@/lib/views/health/task-issues/load";
import { readTaskIssues, type TaskIssuesReadRequest } from "@/lib/views/health/task-issues/read";
import type { TaskExample } from "@/lib/views/traces/sentiment/overview";

/**
 * The tasks behind issues over MCP, for `get_session_issues`,
 * `get_root_causes` and `get_task_economics`: the console's own report
 * (`views/health/task-issues/`), so links, shares and estimates are the same.
 * A report read for a caller that may not read captured text holds none.
 */

export interface TaskIssuesDeps {
  /** The tasks matched to Agent health's issues; null with a switch off or an unreadable window. Not read when left out. */
  loadTaskIssues?: (request: TaskIssuesReadRequest) => Promise<TaskIssuesReport | null>;
}

export const defaultTaskIssuesDeps: TaskIssuesDeps = {
  loadTaskIssues: (request) => readTaskIssues(request),
};

/** The matched tasks of the operation's window, or null. */
export async function taskIssuesOf(
  deps: TaskIssuesDeps,
  request: {
    projectId: string;
    organization: Organization;
    windowDays: WindowDays;
    mayRead: boolean;
    now: Date;
    withExamples?: boolean;
    page?: TaskIssuesReadRequest["page"];
  },
): Promise<TaskIssuesReport | null> {
  return (await deps.loadTaskIssues?.(request)) ?? null;
}

/** Tasks named per issue and result; get_root_causes returns more. */
const TASKS_NAMED = 5;

const SHARE_DIGITS = 4;
const USD_DIGITS = 6;

function gainView(gain: IssueGain | null) {
  if (!gain) return null;
  const { completion, cost, coverage } = gain;
  return {
    taskCompletion: completion && {
      from: round(completion.from, SHARE_DIGITS),
      upTo: round(completion.to, SHARE_DIGITS),
    },
    costPerSuccessUsd: cost && {
      from: round(cost.from, USD_DIGITS),
      to: round(cost.to, USD_DIGITS),
    },
    coverage: coverage === null ? null : round(coverage, SHARE_DIGITS),
    text: gainText(gain),
  };
}

const taskView = ({ taskId, sessionId, turnId, endedAt }: TaskExample) => ({
  taskId,
  sessionId,
  turnId,
  endedAt,
});

/** What an issue does to the window's tasks, as its panel says it; absent for one that hurts none. */
export function issueTasksView(report: TaskIssuesReport | null, issueId: string) {
  if (!report) return {};
  const href = healthPeekHref(report.projectId, report.windowDays, issueId);
  const own = report.counts.issues.get(issueId);
  if (!own || own.failed.length + own.slowed.length === 0) return { href };
  const measured = report.measured.get(issueId);
  const examples = report.examples.get(issueId);
  return {
    href,
    taskImpact: {
      failed: own.failed.length,
      slowedDown: own.slowed.length,
      alsoSeenIn: own.also,
      failedShare: round(own.failedShare, SHARE_DIGITS),
      slowedDownShare: round(own.slowedShare, SHARE_DIGITS),
      // A shipped fix is measured: what it changed takes the place of the estimate.
      ...(measured
        ? { sinceFix: { ...measured, text: measuredText(measured) } }
        : { fixGain: gainView(issueGain(report.tasks, report.matched, new Set([issueId]))) }),
      failedTasks: (examples?.failed ?? []).slice(0, TASKS_NAMED).map(taskView),
      slowedDownTasks: (examples?.slowed ?? []).slice(0, TASKS_NAMED).map(taskView),
    },
  };
}

/** Every failed and slowed-down task, and those no listed issue explains: with the issues' shares they add up to 1. */
export function taskTotalsView({ counts, partial }: TaskIssuesReport) {
  return {
    failed: counts.failed,
    slowedDown: counts.slowed,
    noIssue: {
      failed: counts.none.failed,
      slowedDown: counts.none.slowed,
      failedShare: round(counts.none.failedShare, SHARE_DIGITS),
      slowedDownShare: round(counts.none.slowedShare, SHARE_DIGITS),
    },
    partial,
  };
}

/** What to fix first, as Details of tasks says it; null when there is nothing to say. */
export function fixFirstView(report: TaskIssuesReport) {
  const message = fixFirst(report);
  if (!message) return null;
  return {
    text: message.text,
    failedTasks: message.failed,
    covered: message.covered,
    share: round(message.share, SHARE_DIGITS),
    reached: message.reached,
    issues: message.issues,
    gain: gainView(message.gain),
    partial: report.partial,
  };
}
