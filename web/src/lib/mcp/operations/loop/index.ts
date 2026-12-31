import { z } from "zod";
import { type FixStageView, loadFixStages } from "@/lib/agents/fix-requests/view";
import type { TurnSourceFilter } from "@/lib/ledger/types";
import { isProjectBound, type McpAuthContext } from "@/lib/mcp/auth";
import { invalidParams, McpOperationError, notFound } from "@/lib/mcp/errors";
import { defaultContentAccessDeps, mayReadContent } from "@/lib/mcp/operations/content-access";
import { fixesSummary } from "@/lib/mcp/operations/loop/eval-sets";
import {
  type InsightView,
  loadInsight,
  loadOpenInsights,
  loadProjectFixes,
} from "@/lib/mcp/operations/loop/read";
import { recordLineage } from "@/lib/mcp/operations/loop/record-lineage";
import {
  EvalGateError,
  latestEvalOutcome,
  runSimulation,
  type SimulationOutcome,
} from "@/lib/mcp/operations/loop/simulation";
import { latestTaskSimulations, taskEvalData } from "@/lib/mcp/operations/loop/task-simulation";
import {
  loadTaskListModel,
  loadTaskPage,
  type TaskPageRead,
  taskDetailView,
  taskListView,
} from "@/lib/mcp/operations/loop/tasks";
import { projectScoped, sourceOf, sourceParams, uuidParam } from "@/lib/mcp/operations/params";
import { defineOperation, type McpOperation, type OperationContext } from "@/lib/mcp/registry";
import { capRows, limitParam, TruncationTracker } from "@/lib/mcp/serialize";
import { withStatementTimeout } from "@/lib/platform/db/statement-timeout";
import { getLogger } from "@/lib/platform/logger";
import { getOrganizationByProjectId } from "@/lib/platform/organizations";
import { reportServerException, trackServerEvent } from "@/lib/platform/telemetry";
import { hasEffect, changeOf as simulationChangeOf } from "@/lib/views/eval-gate/change";
import { listEvalBadges } from "@/lib/views/eval-gate/service";
import type { EvalBadge } from "@/lib/views/eval-gate/types";
import type { FixDraftRow } from "@/lib/views/fix-drafts/schema";
import { latestFixDraft } from "@/lib/views/fix-drafts/store";
import { fixRequestsEnabled } from "@/lib/views/fix-requests/gate";
import { testText } from "@/lib/views/fixes/ability-fixes";
import { type ArchivedFix, loadArchivedFixes } from "@/lib/views/fixes/archived";
import { FIX_KINDS } from "@/lib/views/fixes/kinds";
import { loadFixes } from "@/lib/views/fixes/load";
import {
  createFixExperiment,
  createFixShipment,
  getFixExperiment,
  listFixExperiments,
  listFixShipments,
  listProjectShipments,
  type ShippedFixRow,
} from "@/lib/views/fixes/loop-queries";
import { recordFixShipment, shipmentFields } from "@/lib/views/fixes/record-shipment";
import type { FixExperimentRow, FixShipmentRow } from "@/lib/views/fixes/schema";
import { filterFixes, findFix } from "@/lib/views/fixes/select";
import { type FixShipped, shippedByFix, shippedFor } from "@/lib/views/fixes/shipped";
import type { Fix, FixesModel } from "@/lib/views/fixes/types";
import { sessionIssueAgentEnabled } from "@/lib/views/health/issue-judge/gate";
import { issueArchiveEnabled } from "@/lib/views/health/session-issues/gate";
import {
  experimentRef,
  fixRef,
  fixSource,
  insightIdOf,
  shipmentRef,
} from "@/lib/views/lineage/loop-refs";
import { fixSourceRef } from "@/lib/views/lineage/refs";
import type { LineageRef } from "@/lib/views/lineage/types";
import { loadTaskScorers } from "@/lib/views/scorers/task-scores";
import { taskShipmentsFor } from "@/lib/views/task-evals/post-ship";
import { runTaskSimulation } from "@/lib/views/task-evals/simulation";
import { taskEvalViewFor } from "@/lib/views/task-evals/store";
import type { TaskListModel } from "@/lib/views/tasks/model";
import { topLevelTasksHref } from "@/lib/views/tasks/paths";
// The shipment record of the task loop (`fixSeams.recordShipment`): mark_fix_shipped queues
// the post-ship measures with the eval gate on.
import "@/lib/views/task-evals/ship";

/**
 * The improvement loop as tools (RC-43): Insights → Improve → Ship, so an
 * agent connected over MCP can walk from a trace to a shipped fix without the
 * console. Monitor is the existing trace and health tools.
 *
 * Every insight, fix, eval, experiment and shipment carries `source`, a
 * `LineageRef` one step back (`lib/lineage`), and the tools that are cheap to
 * walk further return `chain`, oldest first (`[trace, insight, fix, …,
 * shipment]`), the order RC-45's `chainOf` and the Ship page use. Which stage each tool belongs to
 * lives in `lib/mcp/stages.ts`, not here, so regrouping the stages changes
 * metadata and never a tool.
 *
 * Listed for everyone with app access, as the console's Fixes and Tasks are.
 *
 * `list_tasks` and `get_task` read the Tasks page's model and one task's page, with a task's
 * scorers, scores, eval set and shipments. A fix with tasks is simulated once per task on the
 * task's eval set (`lib/views/task-evals`); other fixes on their own eval set. A fix's `draft` is
 * its newest fix draft.
 */
export interface LoopOperationDeps {
  /** The Tasks page's model, fix counts included (`buildTaskList` with Fixes' open fixes). */
  loadTaskList: (projectId: string, source?: TurnSourceFilter) => Promise<TaskListModel>;
  /** One task as the Task page reads it; null when the latest reading has no such task. */
  loadTaskPage: (
    projectId: string,
    taskId: string,
    source?: TurnSourceFilter,
  ) => Promise<TaskPageRead | null>;
  /** A task's shipment markers and post-ship results, shown with its scores (eval gate on). */
  taskShipmentsFor: (projectId: string, taskId: string) => ReturnType<typeof taskShipmentsFor>;
  latestFixDraft: (projectId: string, fixId: string) => ReturnType<typeof latestFixDraft>;
  /** The scorers attached to the task, with their results of its traces (`scores` in ClickHouse). */
  liveTaskScorers: (projectId: string, taskId: string) => ReturnType<typeof loadTaskScorers>;
  taskEvalViewFor: (projectId: string, taskId: string) => ReturnType<typeof taskEvalViewFor>;
  loadOpenInsights: (projectId: string) => Promise<InsightView[]>;
  loadInsight: (projectId: string, insightId: string) => Promise<InsightView | null>;
  loadProjectFixes: (
    projectId: string,
    fixId?: string,
    options?: { mayRead: boolean },
  ) => Promise<FixesModel | null>;
  /** Whether the caller may read captured text; absent reads as no. */
  mayRead?: (ctx: Pick<OperationContext, "auth" | "projectId">) => Promise<boolean>;
  /** The fixes with the intents each serves, as Fixes reads them, for list_fixes' intent filter. */
  loadProjectFixesWithIntents: (projectId: string) => Promise<FixesModel | null>;
  /** Each simulated fix's eval badge, by fix id, as Fixes shows it (eval gate on). */
  listEvalBadges: (projectId: string) => Promise<Record<string, EvalBadge>>;
  runSimulation: typeof runSimulation;
  runTaskSimulation: typeof runTaskSimulation;
  latestTaskSimulations: (
    projectId: string,
    fixId: string,
  ) => ReturnType<typeof latestTaskSimulations>;
  /** The fix's newest simulation, queued, running or done (RC-70). */
  latestEval: (
    projectId: string,
    fix: Pick<Fix, "id" | "short">,
  ) => Promise<SimulationOutcome | null>;
  /** Whether archiving is on for the project (`sessionIssues`); not asked when left out (off). */
  issueArchiveEnabled?: (projectId: string) => Promise<boolean>;
  /**
   * Each fix's stage, what keeps it from ready and its pending request (RTL-2302), by fix id;
   * null with `fixRequests` off, and the fields are then left out.
   */
  fixStages?: (
    projectId: string,
    fixes: readonly Pick<Fix, "id" | "aliases">[],
  ) => Promise<Record<string, FixStageView> | null>;
  /** The archived fixes of every kind, for list_fixes with includeArchived. */
  loadArchivedFixes?: (projectId: string) => Promise<ArchivedFix[]>;
  /** The fix's newest draft (`lib/views/fix-drafts`). */
  recordLineage: typeof recordLineage;
  createFixExperiment: typeof createFixExperiment;
  getFixExperiment: typeof getFixExperiment;
  listFixExperiments: typeof listFixExperiments;
  createFixShipment: typeof createFixShipment;
  listFixShipments: typeof listFixShipments;
  /** The project's shipments, for list_fixes to mark each shipped fix (RC-72). */
  listProjectShipments: (projectId: string) => ReturnType<typeof listProjectShipments>;
  trackServerEvent: typeof trackServerEvent;
}

export const defaultLoopDeps: LoopOperationDeps = {
  loadTaskList: loadTaskListModel,
  loadTaskPage,
  taskShipmentsFor: (projectId, taskId) => taskShipmentsFor(projectId, taskId),
  latestFixDraft: (projectId, fixId) => latestFixDraft(projectId, fixId),
  liveTaskScorers: (projectId, taskId) => loadTaskScorers(projectId, taskId, new Date()),
  taskEvalViewFor: (projectId, taskId) => taskEvalViewFor(projectId, taskId),
  loadOpenInsights,
  loadInsight,
  loadProjectFixes,
  mayRead: (ctx) => mayReadContent(ctx, defaultContentAccessDeps),
  loadProjectFixesWithIntents: async (projectId) => {
    const organization = await getOrganizationByProjectId(projectId);
    return organization ? loadFixes({ projectId, organization, hallucinations: true }) : null;
  },
  listEvalBadges: (projectId) => listEvalBadges(projectId),
  runSimulation,
  runTaskSimulation,
  latestTaskSimulations: (projectId, fixId) => latestTaskSimulations(projectId, fixId),
  latestEval: (projectId, fix) => latestEvalOutcome(projectId, fix),
  fixStages: async (projectId, fixes) =>
    (await fixRequestsEnabled({ projectId })) ? loadFixStages(projectId, fixes) : null,
  issueArchiveEnabled: async (projectId) => {
    const organization = await getOrganizationByProjectId(projectId);
    return organization ? issueArchiveEnabled(organization) : false;
  },
  loadArchivedFixes: async (projectId) => {
    const organization = await getOrganizationByProjectId(projectId);
    // Fail closed: off, no fix of the Project Agent is read.
    const agentFixes = organization ? await sessionIssueAgentEnabled(organization) : false;
    return withStatementTimeout(
      (db) => loadArchivedFixes(projectId, db, agentFixes ? { agentFixes } : {}),
      { operation: "mcp_archived_fixes" },
    );
  },
  recordLineage,
  createFixExperiment,
  getFixExperiment,
  listFixExperiments,
  createFixShipment,
  listFixShipments,
  listProjectShipments: (projectId) => listProjectShipments(projectId),
  trackServerEvent,
};

const fixIdParam = z
  .string()
  .min(1)
  .max(200)
  .describe(
    "A fix id from list_fixes or get_fix, e.g. issue:<uuid>, craft:<uuid>, rewrite:<uuid>.",
  );

const insightIdParam = uuidParam().describe("An insight id from list_insights.");

const ARM = /^[a-z0-9][a-z0-9._-]{0,39}$/;
const EXPERIMENT_NAME = /^[a-z0-9][a-z0-9._-]{1,79}$/;

/** Who acted, as the stored rows and events name them. */
/** A fix's stage fields (`fixRequests`); none when the switch is off. */
function stageFields(
  stages: Record<string, FixStageView> | null,
  fixId: string,
  options: { history?: boolean } = {},
) {
  const view = stages?.[fixId];
  if (!view) return {};
  return {
    stage: view.stage,
    attention: view.attention.map((item) => item.text),
    fixKey: view.key,
    pendingRequest: view.pendingRequest,
    ...(options.history ? { requests: view.history, test: view.test } : {}),
  };
}

function actorOf(auth: McpAuthContext, projectId: string): string {
  return isProjectBound(auth) ? `project:${projectId}` : auth.externalUserId;
}

function eventContext(ctx: OperationContext) {
  const orgId = ctx.organizationId ? { orgId: ctx.organizationId } : {};
  return isProjectBound(ctx.auth)
    ? { projectId: ctx.projectId, ...orgId }
    : { externalId: ctx.auth.externalUserId, projectId: ctx.projectId, ...orgId };
}

/** The fixes; the ones named from captured text only for a caller that may read it. */
async function requireFixes(
  deps: LoopOperationDeps,
  ctx: Pick<OperationContext, "auth" | "projectId">,
  fixId?: string,
): Promise<FixesModel> {
  const mayRead = (await deps.mayRead?.(ctx)) ?? false;
  const model = await deps.loadProjectFixes(ctx.projectId, fixId, { mayRead });
  if (!model) throw notFound("project");
  return model;
}

/** A fix by its id, an id merged into it, or `issue:<insight id>`; open or applied. */
async function requireFix(
  deps: LoopOperationDeps,
  ctx: Pick<OperationContext, "auth" | "projectId">,
  id: string,
): Promise<Fix> {
  const model = await requireFixes(deps, ctx, id);
  const fix = findFix([...model.open, ...model.applied], id);
  if (!fix) throw notFound("fix");
  return fix;
}

/** A fix's shipped state as the tools report it: its newest shipment's version and time, or null (RC-72). */
const logger = getLogger("mcp/loop");

/**
 * The project's shipments, or none when the read fails: `shipped` is extra to
 * a fix, so a failed read reports it as null rather than failing the tool.
 */
async function readProjectShipments(
  deps: LoopOperationDeps,
  projectId: string,
): Promise<ShippedFixRow[]> {
  try {
    return await deps.listProjectShipments(projectId);
  } catch (err) {
    logger.error({ err, project_id: projectId }, "fix shipments read failed");
    reportServerException(err, `project:${projectId}`, {
      project_id: projectId,
      operation: "mcp_fix_shipments",
    });
    return [];
  }
}

/**
 * Each fix's eval badge, or none when the read fails: like `shipped`, the
 * badge is extra to a fix, as on Fixes, where a failed read shows every fix
 * as not simulated.
 */
async function readEvalBadges(
  deps: LoopOperationDeps,
  projectId: string,
): Promise<Record<string, EvalBadge>> {
  try {
    return await deps.listEvalBadges(projectId);
  } catch (err) {
    logger.error({ err, project_id: projectId }, "fix eval badges read failed");
    reportServerException(err, `project:${projectId}`, {
      project_id: projectId,
      operation: "mcp_fix_eval_badges",
    });
    return {};
  }
}

function shippedView(shipped: FixShipped | null) {
  return shipped
    ? {
        version: shipped.version,
        shippedAt: shipped.shippedAt,
        shipmentId: shipped.shipmentId,
        href: shipped.href,
      }
    : null;
}

function fixRow(
  projectId: string,
  fix: Fix,
  tracker: TruncationTracker,
  shipped: FixShipped | null,
  draft: FixDraftRow | null,
) {
  return {
    id: fix.id,
    title: fix.title,
    why: tracker.text(fix.why, 400),
    kind: fix.kind,
    kindLabel: fix.kindLabel,
    status: fix.status,
    effect: fix.effect
      ? { value: fix.effect.value, detail: fix.effect.detail, basis: fix.effect.basis }
      : null,
    // A tool to build: what its test on past runs proved.
    ...(fix.toolTest ? { testedOnPastRuns: testText(fix.toolTest) } : {}),
    // The share of tasks completed after friction, now and with the issue gone.
    ...(fix.friction ? { friction: fix.friction } : {}),
    evidence: fix.evidence
      ? { strength: fix.evidence.strength, detail: fix.evidence.detail }
      : null,
    insightIds: fix.issues.map((issue) => issue.id),
    taskIds: [...new Set(fix.subject.tasks.map((task) => task.id))],
    draft: draft
      ? {
          id: draft.id,
          status: draft.status,
          origin: draft.origin,
          change: draft.change,
          createdAt: draft.createdAt.toISOString(),
        }
      : null,
    tools: fix.subject.tools.map((tool) => tool.label),
    href: fixRef(projectId, fix).href,
    source: fixSource(projectId, fix),
    shipped: shippedView(shipped),
  };
}

/** The change itself, in the form its engine gives it. */
function changeOf(fix: Fix, tracker: TruncationTracker) {
  const detail = fix.detail;
  switch (detail.source) {
    case "rewrite":
      return {
        type: "searchable_description",
        toolId: detail.row.toolId,
        toolName: detail.row.toolName,
        proposedSearchableDescription: tracker.text(detail.row.proposed, 1_000),
        rationale: tracker.text(detail.row.rationale, 600),
        applyWith: "set_catalog_override",
      };
    case "craft":
      return {
        type: "tool_change",
        steps: detail.change,
        replay: detail.replay,
        definitions: detail.crafted.map((crafted) => ({
          name: crafted.name,
          json: tracker.text(crafted.json, 2_000),
        })),
      };
    case "hallucination":
      return {
        type: "agent_change",
        steps: [detail.change, ...detail.steps],
        places: detail.places.map(({ tool, change, occurrences }) => ({
          tool,
          change,
          occurrences,
        })),
        test: detail.test,
        examples: detail.cases.map((one) => ({ turnId: one.turnId, href: one.href })),
      };
    case "issue":
    case "intent":
    case "session":
      return {
        type: "agent_change",
        steps: detail.changes,
        caveat: detail.caveat,
        // A Project Agent's fix (`sessionIssueModel`): the cause it proved and its investigation.
        ...(detail.source === "session" && detail.agent
          ? {
              writtenBy: detail.agent.mark,
              cause: detail.agent.cause,
              check: detail.agent.check,
              investigation: detail.agent.investigation,
            }
          : {}),
      };
    case "prompt":
      // RTL-2303: the exact base version, the candidate, and the runs it stands on.
      return {
        type: "prompt_edit",
        target: detail.target,
        promptId: detail.promptId,
        promptName: detail.promptName,
        status: detail.status,
        baseVersion: detail.baseLabel,
        liveVersion: detail.liveVersion,
        candidateId: detail.candidateId,
        candidate: detail.candidateText ? tracker.text(detail.candidateText, 4_000) : null,
        base: tracker.text(detail.baseText, 4_000),
        rationale: tracker.text(detail.summary, 600),
        failure: detail.pattern,
        failedRuns: detail.evidence.failedRuns,
        traceIds: detail.evidence.traces.map((trace) => trace.id),
        versionSource: detail.evidence.versionSource,
        baseMoved: detail.baseMoved,
        blockedReason: detail.blockedReason,
        pullRequest: detail.prUrl,
        publishedVersion: detail.publishedVersion,
        restoreVersion: detail.restoreVersion,
        applyWith:
          detail.target === "catalog"
            ? "decide_fix_request with outcome approved and publish: true, once its test passed (Approve & publish; restore: publish_prompt with version)"
            : "open_prompt_edit_pull_request",
      };
  }
}

function experimentView(projectId: string, row: FixExperimentRow, fixSourceRef: LineageRef) {
  return {
    id: row.id,
    name: row.name,
    fixId: row.fixId,
    insightId: row.insightId,
    arms: { baseline: row.baselineArm, candidate: row.candidateArm },
    trafficPercent: row.trafficPercent,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    href: experimentRef(projectId, row).href,
    source: fixSourceRef,
  };
}

function shipmentView(row: FixShipmentRow, source: LineageRef) {
  return {
    id: row.id,
    fixId: row.fixId,
    insightId: row.insightId,
    experimentId: row.experimentId,
    version: row.version,
    notes: row.notes,
    shippedAt: row.shippedAt.toISOString(),
    source,
  };
}

/**
 * trace or metric → insight → fix, oldest first (as `chainOf` returns it), as
 * far as is known with one read.
 */
async function fixChain(
  deps: LoopOperationDeps,
  projectId: string,
  fix: Fix,
): Promise<LineageRef[]> {
  const chain = [fixSource(projectId, fix), fixRef(projectId, fix)];
  const insightId = insightIdOf(fix);
  if (insightId) {
    const insight = await deps.loadInsight(projectId, insightId);
    if (insight) chain.unshift(insight.source);
  }
  return chain;
}

/**
 * Record where the fix came from in the lineage spine before linking anything
 * to it. The spine derives an issue fix's insight on its own, but a craft or
 * rewrite fix is tied to its insight by Fixes (by tool or task), which the
 * spine cannot see; without this link Ship's chain would stop at the fix.
 *
 * Only a source the fix names (an insight, intent or task) is recorded, never
 * `fixSource`'s metric fallback: a recorded link wins over a derived one, so a
 * stored metric would hide the insight the spine derives once one names the
 * fix's proposal.
 */
async function recordFixSource(
  deps: LoopOperationDeps,
  ctx: OperationContext,
  fix: Fix,
  self: LineageRef,
) {
  const source = fixSourceRef(ctx.projectId, fix);
  if (!source) return;
  await deps.recordLineage({
    projectId: ctx.projectId,
    object: self,
    source,
    actor: eventContext(ctx),
  });
}

/** The refusal `run_eval` returns for a fix with nothing to simulate (RC-77). */
export function nothingToSimulateError(reason: string): McpOperationError {
  return new McpOperationError(
    "conflict",
    `This fix has nothing to simulate yet, so no eval was queued. ${reason}`,
    { reason: "nothing_to_simulate" },
  );
}

/**
 * A fix id the eval gate does not know in this project is the same not-found
 * as anywhere else; a fix with nothing to simulate is refused with why (RC-77).
 */
async function simulate(
  deps: LoopOperationDeps,
  ...args: Parameters<LoopOperationDeps["runSimulation"]>
) {
  try {
    return await deps.runSimulation(...args);
  } catch (err) {
    if (err instanceof EvalGateError)
      throw err.code === "nothing-to-simulate"
        ? nothingToSimulateError(err.message)
        : notFound("fix");
    throw err;
  }
}

/** How often an agent should look again while a simulation runs. */
const EVAL_POLL_SECONDS = 20;
/** A fix's instructions arrive whole: the steps are at their end. */
const COPY_CHARS = 10_000;

/**
 * A simulation as `run_eval` and `get_eval` report it, with the hint for what
 * to do next. Simulated means historical runs were replayed with the fix
 * applied and the replay is trusted; a kind the gate cannot simulate, a set
 * with no runs, or a replay that didn't re-enact them (RC-69) has no before
 * and after.
 */
function evalData(outcome: SimulationOutcome, fixId: string, self: LineageRef) {
  const live = outcome.status === "queued" || outcome.status === "running";
  const unreliable = outcome.verdict === "unreliable";
  const simulated = outcome.status === "completed" && outcome.nSimulated > 0 && !unreliable;
  const methods = outcome.methods ?? null;
  const hint = live
    ? `The simulation runs in the background. Call get_eval with this fixId about every ${EVAL_POLL_SECONDS} seconds until status is completed or failed. Do not call run_eval again: it returns this same simulation while it runs.`
    : unreliable
      ? "The replay didn't re-enact the recorded runs (see fidelity and reasons), so there is no verdict. Do not report a before and after for this fix."
      : simulated
        ? "create_experiment to try it on live traffic, or mark_fix_shipped once it is released."
        : outcome.status === "failed"
          ? "The simulation failed. run_eval again to retry it."
          : "Nothing was replayed, so there is no before and after. Do not report this as a simulation.";
  return {
    eval: {
      id: outcome.eval.id,
      fixId,
      status: outcome.status,
      simulated,
      label: outcome.label,
      runs: outcome.nSimulated,
      cases: outcome.nCases,
      before: unreliable ? null : outcome.before,
      after: unreliable ? null : outcome.after,
      verdict: live ? "pending" : (outcome.verdict ?? "not_simulated"),
      fidelity: methods?.fidelity ?? null,
      reasons: methods?.reasons ?? [],
      error: outcome.error,
      href: outcome.href,
      source: self,
      ...(live ? { pollAfterSeconds: EVAL_POLL_SECONDS } : {}),
    },
    simulated,
    hint,
  };
}

export function loopReadOperations(deps: LoopOperationDeps = defaultLoopDeps): McpOperation[] {
  return [
    defineOperation({
      id: "list_tasks",
      domain: "observability",
      title: "List tasks",
      description:
        "List the project's tasks, or one agent's (agentKey) or MCP server's (mcpServer), with their runs, status, finish rate and fix counts, plus the reading's totals, its state, its coverage (the runs it read of the runs its window holds now) and the asks no task serves. Call get_task with a taskId for its steps, issues, scorers and eval set.",
      keywords: ["list tasks", "workflows", "task scores"],
      scope: "project",
      mutates: false,
      contentAccess: "required",
      params: z.object({ ...projectScoped, limit: limitParam, ...sourceParams }),
      async execute(ctx, params) {
        const tracker = new TruncationTracker();
        const source = sourceOf(params);
        const model = await deps.loadTaskList(ctx.projectId, source);
        return {
          data: taskListView(ctx.projectId, model, params.limit, tracker),
          truncated: tracker.value,
          hint:
            model.state === "ready"
              ? "Call get_task with a taskId to read its steps, issues, scorers and eval set."
              : "No tasks to show yet: tasks are read from closed runs by the Agent health analysis.",
        };
      },
    }),
    defineOperation({
      id: "get_task",
      domain: "observability",
      title: "Get task",
      description:
        "Read one task as its page shows it: steps, flow, order stability, self-corrections, issues, fixes, cost, example runs, its scorers (the ones attached to the task, each with its 7-day result and 14-day trend), its eval set, and its shipments with post-ship results. Use list_fixes for the task's fixes.",
      keywords: ["get task", "task scorers", "task eval set"],
      scope: "project",
      mutates: false,
      contentAccess: "required",
      params: z.object({
        ...projectScoped,
        taskId: z.string().min(1).max(200).describe("A task id from list_tasks."),
        ...sourceParams,
      }),
      async execute(ctx, params) {
        const read = await deps.loadTaskPage(ctx.projectId, params.taskId, sourceOf(params));
        if (!read) throw notFound("task");
        const task = read.row;
        const tracker = new TruncationTracker();
        // As the Task page: the task's scorers of the one model.
        const [scorers, evalSet, shipments] = await Promise.all([
          deps.liveTaskScorers(ctx.projectId, task.id),
          deps.taskEvalViewFor(ctx.projectId, task.id),
          deps.taskShipmentsFor(ctx.projectId, task.id),
        ]);
        return {
          data: {
            task: {
              ...task,
              href: topLevelTasksHref(ctx.projectId, task.id),
              // Each scorer carries its own 14-day trend from the `scores` table.
              scorers,
              evalSet: evalSet
                ? {
                    ...evalSet,
                    count: evalSet.rows.length,
                    rows: tracker.take(capRows(evalSet.rows, 50)),
                  }
                : null,
              ...taskDetailView(read, tracker),
              shipments: shipments
                ? tracker.take(capRows(shipments, 10)).map((shipment) => ({
                    ...shipment,
                    notes: shipment.notes === null ? null : tracker.text(shipment.notes, 300),
                  }))
                : null,
            },
          },
          truncated: tracker.value,
          hint: "change_task_scorer and change_task_eval_set edit how the task is scored and tested; list_task_simulations shows its fixes' simulations.",
        };
      },
    }),
    defineOperation({
      id: "list_insights",
      domain: "observability",
      title: "List insights",
      description:
        "The open findings about the agent, worst first, in the words Agent health shows: what went wrong, what it costs, what to do, and the trace or reading it came from (source). Follow one with get_fix. For catalog-level hints use get_improvement_signals.",
      keywords: ["list insights", "agent health", "findings", "what went wrong", "issues"],
      scope: "project",
      mutates: false,
      contentAccess: "required",
      params: z.object({
        ...projectScoped,
        kind: z
          .string()
          .min(1)
          .max(64)
          .optional()
          .describe("Only insights of this kind, e.g. tool_errors."),
        limit: limitParam,
      }),
      async execute(ctx, params) {
        const tracker = new TruncationTracker();
        const all = await deps.loadOpenInsights(ctx.projectId);
        const matching = params.kind ? all.filter((insight) => insight.kind === params.kind) : all;
        const page = tracker.take(capRows(matching, params.limit));
        return {
          data: { count: matching.length, insights: page },
          truncated: tracker.value,
          hint:
            matching.length === 0
              ? "No open insights. Agent health reads closed turns; check list_traces and get_trace_health, and that the analysis has run."
              : "get_fix with an insightId returns the change that resolves it.",
        };
      },
    }),
    defineOperation({
      id: "list_fixes",
      domain: "improvement",
      title: "List fixes",
      description:
        "List proposed fixes with their effect, insightIds, taskIds, draft, eval badge and shipped version, and the Fixes page's counts and potential savings per day, week or month. Filter by insightId, taskId, kind, tool or intent. Call get_fix to read the change.",
      keywords: ["list fixes", "proposed changes", "fixes"],
      scope: "project",
      mutates: false,
      contentAccess: "required",
      params: z.object({
        ...projectScoped,
        insightId: insightIdParam.optional(),
        taskId: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe("Only fixes that affect this task id."),
        kind: z.enum(FIX_KINDS).optional().describe("Only fixes of this kind."),
        tool: z
          .string()
          .min(1)
          .max(500)
          .optional()
          .describe("Only fixes that change this catalog tool id."),
        intent: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe("Only fixes that serve this intent id."),
        status: z.enum(["open", "applied", "all"]).default("open"),
        period: z
          .enum(["day", "week", "month"])
          .default("month")
          .describe("The period savings are scaled to."),
        limit: limitParam,
        includeArchived: z
          .boolean()
          .default(false)
          .describe(
            "Also list the archived fixes of every kind (sessionIssues), apart from the list, each with the id set_fix_archived puts back.",
          ),
      }),
      async execute(ctx, params) {
        const tracker = new TruncationTracker();
        if (params.includeArchived && !((await deps.issueArchiveEnabled?.(ctx.projectId)) ?? false))
          throw new McpOperationError(
            "forbidden",
            "Archiving is not on for this project (sessionIssues).",
            {
              reason: "issue_archive_off",
            },
          );
        // Intents are read only when filtered on: without them a fix loses a link, not its place.
        const loadModel = params.intent
          ? deps.loadProjectFixesWithIntents(ctx.projectId).then((found) => {
              if (!found) throw notFound("project");
              return found;
            })
          : requireFixes(deps, ctx);
        const [model, shipments] = await Promise.all([
          loadModel,
          readProjectShipments(deps, ctx.projectId),
        ]);
        const shipped = shippedByFix(ctx.projectId, shipments);
        const pool =
          params.status === "open"
            ? model.open
            : params.status === "applied"
              ? model.applied
              : [...model.open, ...model.applied];
        const matching = filterFixes(pool, {
          kind: params.kind ?? null,
          task: params.taskId ?? null,
          tool: params.tool ?? null,
          topic: params.intent ?? null,
        }).filter(
          (fix) => !params.insightId || fix.issues.some((issue) => issue.id === params.insightId),
        );
        const page = tracker.take(capRows(matching, params.limit));
        const [badges, stages] = await Promise.all([
          readEvalBadges(deps, ctx.projectId),
          deps.fixStages ? deps.fixStages(ctx.projectId, page) : null,
        ]);
        const fixes = await Promise.all(
          page.map(async (fix) => ({
            ...stageFields(stages, fix.id),
            ...fixRow(
              ctx.projectId,
              fix,
              tracker,
              shippedFor(shipped, fix),
              await deps.latestFixDraft(ctx.projectId, fix.id),
            ),
            evalBadge: badges[fix.id] ?? { state: "none" },
          })),
        );
        return {
          data: {
            count: matching.length,
            fixes,
            summary: fixesSummary(model.stats, params.period, tracker),
            ...(model.failed.length > 0 ? { sourcesNotRead: model.failed } : {}),
            ...(params.includeArchived && deps.loadArchivedFixes
              ? {
                  archived: [
                    ...(await deps.loadArchivedFixes(ctx.projectId)),
                    ...(model.archivedAbilities ?? []),
                  ].map(({ id, kind, title, label, archivedAt }) => ({
                    id,
                    kind,
                    title,
                    label,
                    archivedAt,
                  })),
                }
              : {}),
          },
          truncated: tracker.value,
        };
      },
    }),
    defineOperation({
      id: "get_fix",
      domain: "improvement",
      title: "Get fix",
      description:
        "Read one fix with its change, taskIds, draft, evidence, experiments and shipments. The chain lists its sources in order. A ready draft supplies the change. Pass fixId or insightId. Call run_eval to simulate the fix.",
      keywords: ["get fix", "fix for an insight", "how do i fix"],
      scope: "project",
      mutates: false,
      contentAccess: "required",
      params: z.object({
        ...projectScoped,
        fixId: fixIdParam.optional(),
        insightId: insightIdParam.optional(),
      }),
      async execute(ctx, params) {
        const id = params.fixId ?? (params.insightId ? `issue:${params.insightId}` : null);
        if (!id)
          throw invalidParams("Pass fixId, or insightId for the fix that resolves that insight.");
        const tracker = new TruncationTracker();
        const fix = await requireFix(deps, ctx, id);
        const [chain, experiments, shipments, projectShipments] = await Promise.all([
          fixChain(deps, ctx.projectId, fix),
          deps.listFixExperiments(ctx.projectId, fix.id),
          deps.listFixShipments(ctx.projectId, fix.id),
          // As list_fixes reads it, so a shipment under an id merged into the fix counts here too.
          readProjectShipments(deps, ctx.projectId),
        ]);
        const [draft, stages] = await Promise.all([
          deps.latestFixDraft(ctx.projectId, fix.id),
          deps.fixStages ? deps.fixStages(ctx.projectId, [fix]) : null,
        ]);
        const self = fixRef(ctx.projectId, fix);
        return {
          data: {
            fix: {
              ...stageFields(stages, fix.id, { history: true }),
              ...fixRow(
                ctx.projectId,
                fix,
                tracker,
                shippedFor(shippedByFix(ctx.projectId, [...shipments, ...projectShipments]), fix),
                draft,
              ),
              short: fix.short,
              change: draft?.status === "ready" ? draft.change : changeOf(fix, tracker),
              copy: fix.actions.copy
                ? {
                    label: fix.actions.copy.label,
                    text: tracker.text(fix.actions.copy.text, COPY_CHARS),
                  }
                : null,
              issues: fix.issues.map((issue) => ({
                id: issue.id,
                title: issue.title,
                claim: issue.claim,
                href: issue.href,
              })),
              appliedAt: fix.appliedAt,
            },
            chain,
            experiments: experiments.map((row) => experimentView(ctx.projectId, row, self)),
            shipments: shipments.map((row) => shipmentView(row, self)),
          },
          truncated: tracker.value,
          hint: "run_eval checks the fix on historical runs; then create_experiment, or mark_fix_shipped once it is in a release.",
        };
      },
    }),
    defineOperation({
      id: "get_eval",
      domain: "improvement",
      title: "Get eval of a fix",
      description:
        "Eval gate on a fix, not the evals_* sandbox evals: read the latest simulation of a fix without starting one. A fix with tasks returns one result per task, including scorerVersion and score breakdown. Other fixes return the per-fix result. Poll this tool after run_eval. The eval is null before the first simulation.",
      keywords: ["get eval", "eval result", "simulation status", "fix", "eval gate"],
      scope: "project",
      mutates: false,
      contentAccess: "required",
      params: z.object({ ...projectScoped, fixId: fixIdParam }),
      async execute(ctx, params) {
        const fix = await requireFix(deps, ctx, params.fixId);
        if (fix.subject.tasks.length > 0) {
          const runs = await deps.latestTaskSimulations(ctx.projectId, fix.id);
          if (runs.length === 0)
            return {
              data: { eval: null },
              hint: "No task simulation exists. Call get_fix to check the draft before run_eval.",
            };
          const { eval: view, hint } = taskEvalData(
            ctx.projectId,
            fix.id,
            runs,
            fixRef(ctx.projectId, fix),
          );
          return { data: { eval: view }, hint };
        }
        const outcome = await deps.latestEval(ctx.projectId, fix);
        if (!outcome)
          return {
            data: { eval: null },
            hint: "This fix was never simulated: run_eval queues a simulation.",
          };
        const { eval: view, hint } = evalData(outcome, fix.id, fixRef(ctx.projectId, fix));
        return { data: { eval: view }, hint };
      },
    }),
  ];
}

export function loopWriteOperations(deps: LoopOperationDeps = defaultLoopDeps): McpOperation[] {
  return [
    defineOperation({
      id: "run_eval",
      domain: "writes",
      title: "Run eval on a fix",
      description:
        "Eval gate on a fix, not the evals_* sandbox evals: check a fix before it ships by queueing one simulation per affected task. A fix without tasks uses the per-fix eval. Poll get_eval while runs are pending. If the status is drafting, read get_fix. Call run_eval when the draft is ready. Call mark_fix_shipped when the fix is live.",
      keywords: ["run eval", "simulate a fix", "before and after", "fix", "eval gate"],
      scope: "project",
      mutates: true,
      contentAccess: "required",
      params: z.object({ ...projectScoped, fixId: fixIdParam }),
      async execute(ctx, params) {
        const fix = await requireFix(deps, ctx, params.fixId);
        const actor = actorOf(ctx.auth, ctx.projectId);
        if (fix.subject.tasks.length > 0) {
          const draft = await deps.latestFixDraft(ctx.projectId, fix.id);
          const change = simulationChangeOf(fix, draft?.status === "ready" ? draft.change : null);
          if (!hasEffect(change) && fix.kind !== "rewrite" && fix.kind !== "tell-apart") {
            throw nothingToSimulateError(
              change.unsupportedReason ?? "This fix has no change to simulate.",
            );
          }
          const outcome = await deps.runTaskSimulation(fix.id, {
            projectId: ctx.projectId,
            actor,
            trigger: "mcp",
          });
          const {
            eval: view,
            hint,
            refs,
          } = taskEvalData(
            ctx.projectId,
            fix.id,
            outcome.runs,
            fixRef(ctx.projectId, fix),
            outcome.status,
          );
          await deps.trackServerEvent("fix_eval_run", eventContext(ctx), {
            object_action: "fix_eval_run",
            fix_id: fix.id,
            simulated: view.simulated,
            verdict: view.verdict,
            status: view.status,
            runs: view.runs,
            task_count: outcome.runs.length,
            surface: "mcp",
          });
          return {
            data: { eval: view, chain: [...(await fixChain(deps, ctx.projectId, fix)), ...refs] },
            hint,
          };
        }
        // RC-70: queued for the job worker, never run inline, so a slow
        // simulation can't outlast the MCP request. A simulation already
        // running for this fix is returned as it is.
        const outcome = await simulate(deps, fix.id, {
          projectId: ctx.projectId,
          trigger: "mcp",
          actor,
          background: true,
        });
        const self = fixRef(ctx.projectId, fix);
        const { eval: view, simulated, hint } = evalData(outcome, fix.id, self);

        await deps.trackServerEvent("fix_eval_run", eventContext(ctx), {
          object_action: "fix_eval_run",
          fix_id: fix.id,
          simulated,
          verdict: view.verdict,
          status: outcome.status,
          runs: outcome.nSimulated,
          surface: "mcp",
        });

        return {
          data: {
            eval: view,
            chain: [
              ...(await fixChain(deps, ctx.projectId, fix)),
              { ...outcome.eval, href: outcome.eval.href ?? outcome.href },
            ],
          },
          hint,
        };
      },
    }),
    defineOperation({
      id: "create_experiment",
      domain: "writes",
      title: "Create experiment for a fix",
      description:
        "Declare an A/B experiment for a fix: a name and two arms the agent's runtime tags its spans with (ratel.experiment.id and ratel.experiment.arm), so the experiment pages compare them. Creates a record and its lineage link to the fix; does not change the agent. chain is oldest first: trace, insight, fix, experiment.",
      keywords: ["start experiment", "a/b test", "experiment"],
      scope: "project",
      mutates: true,
      contentAccess: "required",
      params: z.object({
        ...projectScoped,
        fixId: fixIdParam,
        name: z
          .string()
          .regex(EXPERIMENT_NAME, "lowercase letters, digits, '.', '_' or '-'")
          .optional()
          .describe("The ratel.experiment.id value. Defaults to fix-<kind>-<short id>."),
        baselineArm: z.string().regex(ARM).default("baseline"),
        candidateArm: z.string().regex(ARM).default("fix"),
        trafficPercent: z
          .number()
          .int()
          .min(1)
          .max(100)
          .default(50)
          .describe("Share of traffic on the candidate arm."),
      }),
      async execute(ctx, params) {
        if (params.baselineArm === params.candidateArm) {
          throw invalidParams("baselineArm and candidateArm must differ.");
        }
        const fix = await requireFix(deps, ctx, params.fixId);
        const name = params.name ?? defaultExperimentName(fix);
        const created = await deps.createFixExperiment({
          projectId: ctx.projectId,
          fixId: fix.id,
          insightId: insightIdOf(fix),
          name,
          baselineArm: params.baselineArm,
          candidateArm: params.candidateArm,
          trafficPercent: params.trafficPercent,
          createdBy: actorOf(ctx.auth, ctx.projectId),
        });
        if ("duplicate" in created) {
          throw invalidParams(
            `This project already has an experiment named "${name}". Pass another name.`,
          );
        }
        const row = created.row;
        const self = fixRef(ctx.projectId, fix);

        await recordFixSource(deps, ctx, fix, self);
        await deps.recordLineage({
          projectId: ctx.projectId,
          object: experimentRef(ctx.projectId, row),
          source: self,
          actor: eventContext(ctx),
        });
        await deps.trackServerEvent("fix_experiment_created", eventContext(ctx), {
          object_action: "fix_experiment_created",
          fix_id: fix.id,
          experiment_id: row.id,
          traffic_percent: row.trafficPercent,
          surface: "mcp",
        });

        return {
          data: {
            experiment: experimentView(ctx.projectId, row, self),
            runtime: {
              spanAttributes: {
                "ratel.experiment.id": row.name,
                "ratel.experiment.arm": [row.baselineArm, row.candidateArm],
              },
              instructions: `Send ${row.trafficPercent}% of runs with the fix applied and ratel.experiment.arm=${row.candidateArm}, the rest unchanged with ratel.experiment.arm=${row.baselineArm}, all with ratel.experiment.id=${row.name}.`,
            },
            chain: [
              ...(await fixChain(deps, ctx.projectId, fix)),
              experimentRef(ctx.projectId, row),
            ],
          },
          hint: "Once the release carrying the fix is out, mark_fix_shipped with this experimentId.",
        };
      },
    }),
    defineOperation({
      id: "mark_fix_shipped",
      domain: "writes",
      title: "Mark fix shipped",
      description:
        "Record that a fix is live in a version of the agent, linked to the fix, the insight it resolves and, optionally, the experiment that tested it. It then shows on the project's Ship page. Returns the full lineage chain, oldest first: trace, insight, fix, experiment (when given), shipment. Records only; deploys nothing.",
      keywords: ["mark shipped", "released", "ship a fix"],
      scope: "project",
      mutates: true,
      contentAccess: "required",
      params: z.object({
        ...projectScoped,
        fixId: fixIdParam,
        version: shipmentFields.shape.version.describe(
          "The agent version or release that carries the fix, e.g. v1.4.2 or a commit sha.",
        ),
        experimentId: uuidParam()
          .optional()
          .describe("The experiment from create_experiment that tested it."),
        notes: shipmentFields.shape.notes,
      }),
      async execute(ctx, params) {
        const fix = await requireFix(deps, ctx, params.fixId);
        let experiment: FixExperimentRow | null = null;
        if (params.experimentId) {
          experiment = await deps.getFixExperiment(ctx.projectId, params.experimentId);
          if (!experiment || experiment.fixId !== fix.id) throw notFound("experiment for this fix");
        }
        const insightId = insightIdOf(fix);
        const self = fixRef(ctx.projectId, fix);
        const { row, source } = await recordFixShipment(
          {
            projectId: ctx.projectId,
            fix,
            experiment,
            version: params.version,
            notes: params.notes ?? null,
            shippedBy: actorOf(ctx.auth, ctx.projectId),
            actor: eventContext(ctx),
            surface: "mcp",
          },
          deps,
        );

        return {
          data: {
            shipment: {
              ...shipmentView(row, source),
              href: shipmentRef(ctx.projectId, row).href,
              fix: self,
              insight: insightId ? fixSource(ctx.projectId, fix) : null,
            },
            chain: [
              ...(await fixChain(deps, ctx.projectId, fix)),
              ...(experiment ? [experimentRef(ctx.projectId, experiment)] : []),
              shipmentRef(ctx.projectId, row),
            ],
          },
        };
      },
    }),
  ];
}

/** `fix-<kind>-<first 8 of its id>`, e.g. fix-issue-3f2a91c0. */
export function defaultExperimentName(fix: Pick<Fix, "id" | "source" | "sourceId">): string {
  const short =
    fix.sourceId
      .replace(/[^a-z0-9]/gi, "")
      .slice(0, 8)
      .toLowerCase() || "x";
  return `fix-${fix.source}-${short}`;
}
