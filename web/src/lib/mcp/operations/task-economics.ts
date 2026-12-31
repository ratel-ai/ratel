import { z } from "zod";
import { McpOperationError, notFound } from "@/lib/mcp/errors";
import {
  type ContentAccessDeps,
  contentHint,
  defaultContentAccessDeps,
  mayReadContent,
  withheldMarker,
} from "@/lib/mcp/operations/content-access";
import { windowDaysParam } from "@/lib/mcp/operations/health";
import { projectScoped } from "@/lib/mcp/operations/params";
import {
  defaultTaskIssuesDeps,
  fixFirstView,
  type TaskIssuesDeps,
  taskIssuesOf,
} from "@/lib/mcp/operations/task-issues";
import { defineOperation, type McpOperation } from "@/lib/mcp/registry";
import { getAgentHealthLimits } from "@/lib/platform/entitlements";
import type { Organization } from "@/lib/platform/organizations";
import { getOrganizationByProjectId } from "@/lib/platform/organizations";
import { sentimentAnalysisEnabled } from "@/lib/readings/trace-signals/outcomes/gate";
import { agentHealthHref, parseWindowDays } from "@/lib/readings/trace-signals/view";
import { loadTaskEconomics } from "@/lib/views/health/task-economics/load";
import type {
  EconomicsNumbers,
  TaskEconomicsReport,
} from "@/lib/views/health/task-economics/model";

/**
 * Task economics over MCP (`get_task_economics`): traffic, successful tasks,
 * the success rate and the cost per successful task of a window, in total, by
 * UTC day and by intent, and what a task of each status took on average, from the same loader the console reads
 * (`views/health/task-economics/`, ADR 0038). Behind `sentimentAnalysis`, as
 * task completion is, and cut to the plan's Agent health window. Intent names
 * are written from people's asks, so they are returned only to a caller that
 * may read captured text (`mayReadContent`). With `sessionIssues` on too,
 * `fixFirst` is what to fix first (`views/health/task-issues/`), which the console does not show.
 */

export const TASK_ECONOMICS_OPERATION = "get_task_economics";

export interface TaskEconomicsOperationDeps extends ContentAccessDeps, TaskIssuesDeps {
  getOrganization: (projectId: string) => Promise<Organization | null>;
  sentimentAnalysisEnabled: (organization: Organization) => Promise<boolean>;
  loadTaskEconomics: (
    projectId: string,
    windowDays: number,
    now: Date,
  ) => Promise<TaskEconomicsReport>;
  now: () => Date;
}

export const defaultTaskEconomicsDeps: TaskEconomicsOperationDeps = {
  ...defaultContentAccessDeps,
  ...defaultTaskIssuesDeps,
  getOrganization: (projectId) => getOrganizationByProjectId(projectId),
  sentimentAnalysisEnabled: (organization) => sentimentAnalysisEnabled(organization),
  loadTaskEconomics: (projectId, windowDays, now) =>
    loadTaskEconomics(projectId, windowDays, { now }),
  now: () => new Date(),
};

/** The numbers as an agent reads them: the same fields, nothing rounded away. `get_overview`'s Successful tasks reads them too. */
export function numbersView(numbers: EconomicsNumbers) {
  return {
    traffic: numbers.traffic,
    successful: numbers.successful,
    completed: numbers.completed,
    completedAfterFriction: numbers.friction,
    notCompleted: numbers.failed,
    successRate: numbers.successRate,
    costPerSuccessUsd: numbers.costPerSuccess,
    spendUsd: numbers.spendUsd,
    pricedTasks: numbers.pricedTasks,
    pricedSuccessful: numbers.pricedSuccessful,
    coverage: numbers.coverage,
  };
}

export function taskEconomicsOperations(
  deps: TaskEconomicsOperationDeps = defaultTaskEconomicsDeps,
): McpOperation[] {
  return [
    defineOperation({
      id: TASK_ECONOMICS_OPERATION,
      domain: "observability",
      title: "Get task economics",
      description:
        "Traffic, successful tasks (friction counts), success rate and cost per successful task: totals, change, by UTC day and by intent. Failed tasks' spend counts; unpriced tasks are left out, with the coverage. No priced success gives null, never $0. fixFirst: the issues behind 80% of failed tasks and what a fix gains. Cost by model or day: get_cost_by_day. Behind Sentiment analysis.",
      keywords: [
        "task economics",
        "cost per successful task",
        "success rate",
        "successful tasks",
        "traffic",
        "task completion",
      ],
      scope: "project",
      mutates: false,
      contentAccess: "checked",
      params: z.object({
        ...projectScoped,
        windowDays: windowDaysParam,
      }),
      async execute(ctx, params) {
        const organization = await deps.getOrganization(ctx.projectId);
        if (!organization) throw notFound("project");
        if (!(await deps.sentimentAnalysisEnabled(organization)))
          throw new McpOperationError(
            "forbidden",
            "Sentiment analysis is not on for this project.",
            { reason: "sentiment_analysis_off" },
          );
        const limits = getAgentHealthLimits(organization);
        const windowDays = parseWindowDays(String(params.windowDays), limits.agentHealthWindowDays);
        const now = deps.now();
        const content = await mayReadContent(ctx, deps);
        const [report, taskIssues] = await Promise.all([
          deps.loadTaskEconomics(ctx.projectId, windowDays, now),
          taskIssuesOf(deps, {
            projectId: ctx.projectId,
            organization,
            windowDays,
            mayRead: content,
            now,
          }),
        ]);
        return {
          data: {
            windowDays,
            ...(windowDays !== params.windowDays ? { requestedWindowDays: params.windowDays } : {}),
            from: report.from.toISOString(),
            to: report.to.toISOString(),
            totals: { ...numbersView(report.totals), unknown: report.totals.unknown },
            previous: report.previous ? numbersView(report.previous) : null,
            change: report.change,
            averagesByStatus: report.averages.map((row) => ({
              status: row.status,
              tasks: row.tasks,
              toolCalls: row.toolCalls,
              costUsd: row.costUsd,
            })),
            // Behind `sessionIssues` too: the fewest issues behind 80% of the failed tasks.
            ...(taskIssues ? { fixFirst: fixFirstView(taskIssues) } : {}),
            days: report.days.map((day) => ({ day: day.day, ...numbersView(day) })),
            intents: report.intents.map((intent) => ({
              id: intent.id,
              // Written from people's asks: withheld without content access, but "No intent" is ours.
              label: content || intent.id === null ? intent.label : null,
              ...numbersView(intent),
            })),
            coverage: report.totals.coverage,
            capped: report.capped,
            sessions: report.sessions,
            modelChecked: report.modelChecked,
            notes: report.notes,
            href: agentHealthHref(ctx.projectId, windowDays),
            ...withheldMarker(content),
          },
          hint: contentHint(
            content,
            "Rates and coverage are 0 to 1. change: traffic, successful and costPerSuccess as a share of the previous window, successRate in points; null when either window has too few tasks. averagesByStatus: per task; toolCalls is null when the agent sends none, costUsd when no task of the status is priced.",
          ),
        };
      },
    }),
  ];
}
