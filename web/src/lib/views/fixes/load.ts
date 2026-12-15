import "@/lib/views/fixes/craft-drafts";
import "@/lib/views/quality/fix-rewrites";
import {
  type BoundReadDb,
  supplementaryReadTimeoutMs,
  withStatementTimeout,
} from "@/lib/platform/db/statement-timeout";
import { getAgentHealthLimits, getLimits } from "@/lib/platform/entitlements";
import { getLogger } from "@/lib/platform/logger";
import type { Organization } from "@/lib/platform/organizations";
import { publicBaseUrl } from "@/lib/platform/public-url";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { figureCaption, signalTitle } from "@/lib/readings/trace-signals/claims";
import type { TraceSignalRow, TraceSignalRunRow } from "@/lib/readings/trace-signals/schema";
import {
  loadCatalogNames,
  loadCatalogTools,
  loadSucceededTools,
} from "@/lib/readings/trace-signals/signals/analysis-context";
import { evidenceSpanDays } from "@/lib/readings/trace-signals/signals/project-metrics";
import { latestSignalRun, listOpenSignals } from "@/lib/readings/trace-signals/signals/queries";
import {
  catalogIdentities,
  unknownToolsToProbe,
} from "@/lib/readings/trace-signals/signals/unknown-tool-standing";
import type { StoredWorkflows } from "@/lib/readings/trace-signals/signals/workflow-stored";
import { loadWorkflowLabels } from "@/lib/readings/trace-signals/workflows/label-queries";
import {
  type WorkflowLabels,
  workflowDisplayName,
} from "@/lib/readings/trace-signals/workflows/name";
import { type AgentFixRow, readAgentFixes } from "@/lib/views/health/issue-judge/store";
import {
  type AppliedSessionIssue,
  listAppliedSessionIssues,
  listOpenSessionIssues,
} from "@/lib/views/health/session-issues/stored";
import { claimModel } from "@/lib/views/health/signals/claims-model";
import { parseRunSummary, toSignalRecord } from "@/lib/views/health/signals/page-view";
import { buildFixes, type IssueInput, type TaskInput, type TopicInput } from "./build";
import type { CatalogTool } from "./code-free";
import { NO_PRICE } from "./crafter-types";
import { type DraftFixInput, fixSeams, type RewriteRead } from "./seams";
import { measureFix } from "./session-effect";
import type { SessionIssueInput } from "./session-issues";
import { loadTopicInputs } from "./topics";
import type { FixesModel, FixSource, FixUsage } from "./types";
import { loadTaskUsage, storedTaskUsage } from "./usage";

/**
 * Fixes' reads: every source on its own, under a statement timeout, each degrading to "not
 * read" (logged and reported by `loadOrFallback`), so one failing source costs its fixes and a
 * notice, never the page. Names, tasks and topics are garnish: without them a fix loses a link,
 * not its place.
 *
 * Other pages call `loadFixes` and then pick theirs with `fixesForSubject`.
 *
 * Owned (ADR-0004): the issue and intent sources and the task usage are read here; the tool
 * crafter's drafts with their windows, quality's rewrites and the override adoption arrive
 * through `fixSeams`, each in a read of its own. Unset, a seam contributes nothing and is not a
 * failed source. Fixes lists only changes stated without the customer's code, and reads the
 * stored session issues as fixes with the ones a person marked applied.
 */

export interface LoadFixesDeps {
  /** The database the reads run on; the pool by default. */
  db?: BoundReadDb;
}

const defaultDeps: LoadFixesDeps = {};

export async function loadFixes(input: {
  projectId: string;
  organization: Organization;
  now?: Date;
  /** False skips the topic read, for callers that only need fixes and their issues (the Overview). */
  topics?: boolean;
  deps?: Partial<LoadFixesDeps>;
}): Promise<FixesModel> {
  const { projectId, organization } = input;
  const deps = { ...defaultDeps, ...input.deps };
  const now = input.now ?? new Date();
  const distinctId = `project:${projectId}`;
  const read = <T>(
    operation: string,
    fallback: T,
    load: (db: BoundReadDb) => Promise<T>,
    timeoutMs?: number | null,
  ) =>
    loadOrFallback({
      operation,
      distinctId,
      fallback,
      load: () =>
        withStatementTimeout(load, {
          operation,
          ...(deps.db ? { db: deps.db } : {}),
          ...(timeoutMs === undefined ? {} : { timeoutMs }),
        }),
    });

  // Rewrites exist only where quality has landed and the limits include match quality.
  const rewritesOn =
    fixSeams.loadRewrites !== undefined && getLimits(organization).matchQualityRunsPerMonth > 0;
  const supplementary = supplementaryReadTimeoutMs();

  // What each tool's description and schema already say: Fixes states changes from errors alone.
  const catalog = await read(
    "fixes_catalog_tools",
    [] as CatalogTool[],
    (db) => loadCatalogTools(projectId, db),
    supplementary,
  );
  const [names, run, labels, issueRows, topics, sessionIssues, sessionApplied] = await Promise.all([
    read("fixes_catalog_names", new Map<string, string>(), (db) => loadCatalogNames(projectId, db)),
    read<TraceSignalRunRow | null>("fixes_signal_run", null, (db) =>
      latestSignalRun(projectId, db, "completed"),
    ),
    read<WorkflowLabels>(
      "fixes_task_labels",
      new Map(),
      (db) => loadWorkflowLabels(projectId, db),
      supplementary,
    ),
    read<TraceSignalRow[] | null>("fixes_issues", null, (db) => listOpenSignals(projectId, db)),
    input.topics === false
      ? Promise.resolve([] as TopicInput[])
      : read<TopicInput[]>(
          "fixes_topics",
          [],
          (db) => loadTopicInputs(projectId, db, now),
          supplementary,
        ),
    // Stored by the signal run: one read of open rows, never the detection itself.
    read<SessionIssueInput[] | null>(
      "fixes_session_issues",
      null,
      (db) => listOpenSessionIssues(projectId, db),
      supplementary,
    ),
    // The fixes a person marked applied, to say before and since. Not read, the open fixes are still listed.
    read<AppliedSessionIssue[]>(
      "fixes_session_applied",
      [],
      (db) => listAppliedSessionIssues(projectId, db),
      supplementary,
    ),
  ]);

  const summary = run ? parseRunSummary(run.summary) : null;
  const price = fixSeams.priceOf ? fixSeams.priceOf(summary?.daily ?? []) : NO_PRICE;
  const { loadDrafts, loadDraftWindows, loadRewrites, loadOverrideAdoption } = fixSeams;
  const [drafts, rewrites, overridesAdopted] = await Promise.all([
    loadDrafts
      ? read<DraftFixInput[] | null>("fixes_drafts", null, (db) =>
          loadDrafts(projectId, db, { names, price }),
        )
      : Promise.resolve([] as DraftFixInput[]),
    rewritesOn && loadRewrites
      ? read<RewriteRead | null>("fixes_rewrites", null, (db) =>
          loadRewrites(projectId, organization, db, now),
        )
      : Promise.resolve(null),
    rewritesOn && loadOverrideAdoption
      ? read<boolean | null>("fixes_override_adoption", null, (db) =>
          loadOverrideAdoption(projectId, db, now),
        )
      : Promise.resolve(null),
  ]);

  // The Project Agent's checked fixes. Not read, the rest are still listed.
  const agentFixes = await read<AgentFixRow[]>(
    "fixes_agent_fixes",
    [],
    (db) => readAgentFixes(projectId, db),
    supplementary,
  );

  const failed: FixSource[] = [];
  if (loadDrafts && drafts === null) failed.push("craft");
  if (issueRows === null) failed.push("issue");
  if (rewritesOn && rewrites === null) failed.push("rewrite");
  if (sessionIssues === null) failed.push("session");

  const shown = getAgentHealthLimits(organization).agentHealthSignalsShown;
  const spanDays =
    run && summary
      ? evidenceSpanDays(summary.daily, run.windowEnd, run.windowDays) || run.windowDays
      : 30;

  // Stored by the signal job; a run from before the stored totals is read live once more.
  const taskUsage = !run
    ? new Map<string, FixUsage>()
    : (storedTaskUsage(summary?.workflows, run) ??
      (await read(
        "fixes_task_usage",
        new Map<string, FixUsage>(),
        (db) => loadTaskUsage(projectId, run, db),
        supplementary,
      )));
  const draftRunIds = [...new Set((drafts ?? []).flatMap((draft) => draft.runId ?? []))];
  const windowByRun =
    loadDraftWindows && draftRunIds.length > 0
      ? await read("fixes_draft_windows", new Map<string, number | null>(), (db) =>
          loadDraftWindows(projectId, draftRunIds, db),
        )
      : new Map<string, number | null>();
  // The stored task cost survives source-event retention and matches the task page.
  for (const task of summary?.workflows?.items ?? []) {
    const cost = task.reading?.version === 1 ? task.reading.cost : null;
    if (
      cost &&
      cost.pricedRuns > 0 &&
      cost.totalUsd !== null &&
      Number.isFinite(cost.totalUsd) &&
      cost.totalUsd >= 0
    ) {
      taskUsage.set(task.id, {
        ...(taskUsage.get(task.id) ?? { tokens: null, ms: null }),
        usd: cost.totalUsd,
        windowDays: run ? (run.windowEnd.getTime() - run.windowStart.getTime()) / 86_400_000 : 30,
      });
    }
  }

  // The plan's cut, as on Agent health: the worst issues first, the rest not read.
  const issues = issueInputs(
    (issueRows ?? []).slice(0, Number.isFinite(shown) ? Math.max(0, Math.floor(shown)) : undefined),
    names,
    spanDays,
    labels,
  );
  // Asked only of a project with such an issue. A failed look-up leaves today's fix, never a wrong skip.
  const toProbe = unknownToolsToProbe(issues, catalogIdentities(names));
  const succeededToolIds =
    run && toProbe.length > 0
      ? await read(
          "fixes_unknown_tool_ok_calls",
          new Set<string>(),
          (db) => loadSucceededTools(projectId, toProbe, run, db),
          supplementary,
        )
      : new Set<string>();

  return buildFixes({
    projectId,
    names,
    rewrites: rewritesOn ? (rewrites?.rewrites ?? []) : null,
    dismissedRewrites: rewrites?.dismissed ?? [],
    drafts: (drafts ?? []).map((draft) =>
      draft.gain && draft.runId
        ? { ...draft, gain: { ...draft.gain, windowDays: windowByRun.get(draft.runId) ?? null } }
        : draft,
    ),
    issues,
    provenOnly: true,
    mcpSetupUrl: mcpSetupUrl(projectId),
    catalog,
    succeededToolIds,
    tasks: taskInputs(summary?.workflows, names, labels),
    taskUsage,
    topics,
    overridesAdopted,
    failed,
    sessionIssues,
    agentFixes,
    sessionApplied: sessionApplied.map((applied) => ({
      issue: applied.issue,
      appliedAt: new Date(applied.fixedAt).toISOString(),
      measured: measureFix(applied.baseline, applied.after, { sampleSize: true }),
    })),
    // The page reads the plan's window, whatever the signal run read: the links ask for no more.
    sessionIssueWindow: {
      planDays: getAgentHealthLimits(organization).agentHealthWindowDays,
      now: now.getTime(),
      // Agent health lists the session issues: their own page is gone.
      onAgentHealth: true,
    },
  });
}

/** Open issues in their own words, for the limits' cut (worst first). */
export function issueInputs(
  rows: readonly TraceSignalRow[],
  names: ReadonlyMap<string, string>,
  spanDays: number,
  labels: WorkflowLabels,
): IssueInput[] {
  return rows.flatMap((row): IssueInput[] => {
    // A kind this build cannot tell in words is left out until it can.
    const record = toSignalRecord(row);
    if (!record) return [];
    const claim = claimModel(record, names, spanDays, labels);
    const storedRoute = typeof record.metrics.route === "string" ? record.metrics.route : null;
    return [
      {
        id: record.id,
        kind: record.kind,
        route: storedRoute ?? claim.fixRoute,
        subjectKind: record.subjectKind,
        subjectKey: record.subjectKey,
        toolIds: record.subjectKind === "query_cluster" ? [] : [...record.subjectIds],
        taskId: record.subjectKind === "workflow" ? record.subjectKey : null,
        topicId: (record.subjectKind as string) === "topic" ? record.subjectKey : null,
        title: signalTitle(record.kind),
        claim: claim.claim,
        cost: claim.cost,
        figureRaw: claim.figure.raw,
        figure: claim.figure.display
          ? { display: claim.figure.display, caption: figureCaption(record.kind, claim.figure) }
          : null,
        fix: claim.fix,
        caveat: claim.caveat,
        severity: record.severity,
        impact: record.impact,
        n: record.n,
        totalTurns: record.totalTurns,
        metrics: record.metrics,
        proposal:
          row.proposalKind && row.proposalId
            ? { kind: row.proposalKind, id: row.proposalId }
            : null,
        firstSeenAt: record.firstSeenAt,
      },
    ];
  });
}

/** The tasks of the latest reading, named as Agent health names them. */
export function taskInputs(
  workflows: StoredWorkflows | undefined,
  names: ReadonlyMap<string, string>,
  labels: WorkflowLabels,
): TaskInput[] {
  return (workflows?.items ?? []).map((workflow) => ({
    id: workflow.id,
    label: workflowDisplayName(workflow, names, labels),
    named: labels.has(workflow.id),
    runs: workflow.runs,
    tools: workflow.coreTools,
  }));
}

/** The project's MCP setup page, absolute, for a fix's instructions; null without a public origin. */
function mcpSetupUrl(projectId: string): string | null {
  try {
    return `${publicBaseUrl()}/project/${projectId}/mcp-setup`;
  } catch (error) {
    getLogger("fixes/load").warn({ err: error }, "mcp setup link left out: no public origin");
    return null;
  }
}
