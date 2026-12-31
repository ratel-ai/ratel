import { z } from "zod";
import { McpOperationError, notFound } from "@/lib/mcp/errors";
import {
  type ContentAccessDeps,
  contentHint,
  mayReadContent,
  readContentOptIn,
  withheldMarker,
} from "@/lib/mcp/operations/content-access";
import { windowDaysParam } from "@/lib/mcp/operations/health";
import { projectScoped } from "@/lib/mcp/operations/params";
import {
  defaultTaskIssuesDeps,
  type TaskIssuesDeps,
  taskIssuesOf,
} from "@/lib/mcp/operations/task-issues";
import { defineOperation, type McpOperation } from "@/lib/mcp/registry";
import { round, TruncationTracker } from "@/lib/mcp/serialize";
import { getAgentHealthLimits } from "@/lib/platform/entitlements";
import type { Organization } from "@/lib/platform/organizations";
import { getOrganizationByProjectId } from "@/lib/platform/organizations";
import { sentimentAnalysisEnabled } from "@/lib/readings/trace-signals/outcomes/gate";
import { parseWindowDays, type WindowDays } from "@/lib/readings/trace-signals/view";
import { rootCauseIssues } from "@/lib/views/health/task-issues/root-cause-issues";
import { ROW_EXAMPLES } from "@/lib/views/traces/sentiment/overview";
import { CAUSE_LABEL, CAUSE_MEANING } from "@/lib/views/traces/sentiment/page-kinds";
import { reasonWords, rootCauseKey } from "@/lib/views/traces/sentiment/page-links";
import { loadRootCauses } from "@/lib/views/traces/sentiment/page-load";
import type { SentimentPageModel } from "@/lib/views/traces/sentiment/page-model";
import {
  parseSentimentQuery,
  rootCausesHref,
  SENTIMENT_SORTS,
  type SentimentQuery,
} from "@/lib/views/traces/sentiment/page-paths";

/**
 * Root cause analysis over MCP (`get_root_causes`): the panel's reasons, the
 * root causes under each (a cause and a tool), and each root cause's tasks
 * with every turn id and the failing one, so an agent walks from a reason to
 * the failing turn (`get_turn`) as a person does in the console. It reads
 * `loadRootCauses`, the console's own loader, behind `sentimentAnalysis` and
 * on the plan's window, with the panel's filters parsed by the panel's own
 * parser. A task's first request is people's text: returned only to a caller
 * that may read content (`mayReadContent`).
 */

export interface RootCausesOperationDeps extends ContentAccessDeps, TaskIssuesDeps {
  getOrganization: (projectId: string) => Promise<Organization | null>;
  sentimentAnalysisEnabled: (organization: Organization) => Promise<boolean>;
  loadRootCauses: (options: {
    projectId: string;
    windowDays: WindowDays;
    query: SentimentQuery;
    mayReadContent: boolean;
  }) => Promise<SentimentPageModel>;
}

export const defaultRootCausesDeps: RootCausesOperationDeps = {
  ...defaultTaskIssuesDeps,
  getOrganization: (projectId) => getOrganizationByProjectId(projectId),
  sentimentAnalysisEnabled: (organization) => sentimentAnalysisEnabled(organization),
  loadRootCauses: (options) => loadRootCauses(options),
  contentOptIn: readContentOptIn,
};

/** A request is returned up to here: the panel shows the same cut. */
const REQUEST_CHARS = 240;

const filter = (describe: string) => z.string().min(1).max(200).optional().describe(describe);

export function rootCausesOperations(
  deps: RootCausesOperationDeps = defaultRootCausesDeps,
): McpOperation[] {
  return [
    defineOperation({
      id: "get_root_causes",
      domain: "observability",
      title: "Get root causes",
      description:
        "Root cause analysis as the console panel shows it: why tasks were not completed or needed friction, by reason; each reason's root causes (cause, tool, meaning), the issues behind each, and its newest tasks with time, turns, cost, every turn id and the failing one for get_turn. Filters: status, reason, cause, tool, intent. A task's request is returned only where the caller may read content.",
      keywords: [
        "root causes",
        "root cause analysis",
        "why tasks failed",
        "not completed",
        "failed tasks",
        "task completion reasons",
        "step limit",
        "silent failure",
      ],
      scope: "project",
      mutates: false,
      contentAccess: "checked",
      params: z.object({
        ...projectScoped,
        windowDays: windowDaysParam,
        task: z
          .enum(["not_completed", "completed_after_friction"])
          .optional()
          .describe("Only tasks with this result."),
        reason: filter("Only this reason (a reasons[].reason)."),
        cause: filter("Only this cause (a causes[].cause)."),
        tool: filter("Only this tool: a catalog id, or skill:<id>."),
        intent: filter("Only tasks whose first turn is in this intent id (list_intents), or none."),
        sort: z
          .enum(SENTIMENT_SORTS)
          .default("impact")
          .describe(
            "Order of reasons and causes: impact (tasks), sessions, share, cost, time or recent.",
          ),
        tasksPerCause: z
          .number()
          .int()
          .min(1)
          .max(ROW_EXAMPLES)
          .default(5)
          .describe(`Tasks returned per root cause, newest first (max ${ROW_EXAMPLES}).`),
      }),
      async execute(ctx, params) {
        const organization = await deps.getOrganization(ctx.projectId);
        if (!organization) throw notFound("project");
        if (!(await deps.sentimentAnalysisEnabled(organization)))
          throw new McpOperationError(
            "forbidden",
            "Root cause analysis is not on for this project (sentimentAnalysis).",
            { reason: "sentiment_analysis_off" },
          );
        const limits = getAgentHealthLimits(organization);
        const windowDays = parseWindowDays(String(params.windowDays), limits.agentHealthWindowDays);
        // The panel's own parser: the same filters mean the same here as in the console.
        const query = parseSentimentQuery({
          task: params.task,
          why: params.reason,
          cause: params.cause,
          tool: params.tool,
          intent: params.intent,
          sort: params.sort,
        });
        const content = await mayReadContent(ctx, deps);
        const [model, taskIssues] = await Promise.all([
          deps.loadRootCauses({
            projectId: ctx.projectId,
            windowDays,
            query,
            mayReadContent: content,
          }),
          taskIssuesOf(deps, {
            projectId: ctx.projectId,
            organization,
            windowDays,
            mayRead: content,
            now: new Date(),
          }),
        ]);
        const tracker = new TruncationTracker();
        const money = (usd: number | null) => (usd === null ? null : round(usd, 6));
        const { overview } = model;
        const issues = taskIssues && rootCauseIssues(overview.groups, taskIssues);
        return {
          data: {
            state: model.state,
            windowDays,
            ...(windowDays !== params.windowDays ? { requestedWindowDays: params.windowDays } : {}),
            filters: query.filters,
            sort: query.sort,
            tasks: overview.tasks,
            completed: overview.completed,
            notCompleted: overview.notCompleted,
            completion: overview.completion === null ? null : round(overview.completion, 4),
            reasons: overview.groups.map((group) => {
              const words = reasonWords(group.reason);
              return {
                result: group.result,
                reason: group.reason,
                label: words.label,
                meaning: words.meaning,
                tasks: group.tasks,
                sessions: group.sessions,
                costUsd: money(group.costUsd),
                tokens: group.tokens,
                timeMs: group.timeMs,
                lastSeen: group.lastSeen,
                causes: group.rows.map((row) => {
                  const shown = row.examples.slice(0, params.tasksPerCause);
                  tracker.mark(row.examples.length > shown.length);
                  return {
                    cause: row.cause,
                    label: row.cause ? CAUSE_LABEL[row.cause] : "No cause found",
                    meaning: row.cause ? CAUSE_MEANING[row.cause] : null,
                    tool: row.tool,
                    readBy: row.readBy,
                    avoidable: row.avoidable,
                    tasks: row.tasks,
                    sessions: row.sessions,
                    costUsd: money(row.costUsd),
                    tokens: row.tokens,
                    lastSeen: row.lastSeen,
                    // The issues that failed or slowed these tasks down, as the panel links them.
                    ...(issues ? { issues: issues[rootCauseKey(group, row)] ?? [] } : {}),
                    moreTasks: Math.max(0, row.tasks - shown.length),
                    taskList: shown.map((example) => ({
                      taskId: example.taskId,
                      sessionId: example.sessionId,
                      startedAt: example.startedAt,
                      endedAt: example.endedAt,
                      turns: example.turns,
                      turnIds: example.turnIds,
                      failingTurnId: example.turnId,
                      costUsd: money(example.costUsd),
                      tokens: example.tokens,
                      cause: example.cause,
                      request:
                        content && example.request
                          ? tracker.text(example.request, REQUEST_CHARS)
                          : null,
                    })),
                  };
                }),
                moreCauses: group.moreRows,
              };
            }),
            href: rootCausesHref(ctx.projectId, {
              days: windowDays,
              filters: query.filters,
              sort: query.sort,
            }),
            ...withheldMarker(content),
          },
          truncated: tracker.value,
          hint: contentHint(
            content,
            "get_turn with a failingTurnId shows the calls and why the task was not completed; tasksPerCause returns more tasks.",
          ),
        };
      },
    }),
  ];
}
