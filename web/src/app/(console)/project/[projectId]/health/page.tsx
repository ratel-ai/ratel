import { PEEK_PARAM } from "@ratel/design-system/peek";
import { Suspense } from "react";
import { FocusedHealthView } from "@/components/console/health/focused/FocusedHealthView";
import { SummarySkeleton } from "@/components/console/health/v2/SummarySkeleton";
import {
  type SummaryImports,
  SummaryNoDatabase,
  type SummaryRootCauses,
  type SummaryShare,
} from "@/components/console/health/v2/SummaryView";
import { SourcePicker } from "@/components/console/sources/SourcePicker";
import { loadPanelTurn } from "@/components/console/turn-panel/load";
import { composition } from "@/lib/composition";
import { hasUsableApiKey } from "@/lib/console/has-api-key";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import type { EditionUi } from "@/lib/contracts/composition";
import { timed } from "@/lib/contracts/timing-spans";
import { dbConfigured } from "@/lib/platform/db/request";
import { supplementaryReadTimeoutMs } from "@/lib/platform/db/statement-timeout";
import {
  billingSelfServe,
  fullAgentHealthPlanName,
  getAgentHealthLimits,
} from "@/lib/platform/entitlements";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import {
  afterOutsideSupportSession,
  isRestrictedBySupportSession,
} from "@/lib/platform/support-session";
import { trackProductEvent } from "@/lib/platform/telemetry";
import { hallucinationDetectionEnabled } from "@/lib/readings/trace-signals/hallucinations/gate";
import {
  type InferredToolShare,
  loadInferredToolShare,
  toolCallsInferred,
} from "@/lib/readings/trace-signals/inferred-tools-query";
import { sentimentAnalysisEnabled } from "@/lib/readings/trace-signals/outcomes/gate";
import { type PartialReading, partialReading } from "@/lib/readings/trace-signals/partial-reading";
import { loadPartialFacts } from "@/lib/readings/trace-signals/partial-reading-query";
import { projectProfileFor } from "@/lib/readings/trace-signals/profile-store";
import {
  applyPlanLimits,
  hasSignals,
  LOW_CONFIDENCE_FLOOR,
  parseWindowDays,
  windowOptionsForPlan,
} from "@/lib/readings/trace-signals/view";
import { loadFixes } from "@/lib/views/fixes/load";
import type { FixesModel } from "@/lib/views/fixes/types";
import { sharedFixedWindowCache } from "@/lib/views/health/fixed-window-cache";
import {
  type HallucinationRateCard,
  loadHallucinationRateCard,
} from "@/lib/views/health/hallucinations/rate-card";
import { importIssues } from "@/lib/views/health/import-issues";
import { turnsPerIssue } from "@/lib/views/health/issue-examples";
import {
  sessionIssueAgentEnabled,
  sessionIssueReadsEnabled,
} from "@/lib/views/health/issue-judge/gate";
import { loadHealthPageModel, pendingHealthModel } from "@/lib/views/health/page-model";
import { loadHealthPageState } from "@/lib/views/health/page-state-load";
import { healthReportHref } from "@/lib/views/health/report-href";
import {
  loadTaskCompletionCard,
  type TaskCompletionCard,
} from "@/lib/views/health/root-causes/completion-card";
import { issueFixLinks } from "@/lib/views/health/session-issues/fix-links";
import {
  healthOneIssueListEnabled,
  issueArchiveEnabled,
  sessionIssueCoverageEnabled,
  sessionIssuesEnabled,
  sessionIssueWaitsEnabled,
} from "@/lib/views/health/session-issues/gate";
import {
  loadOneIssueList,
  type OneIssueListModel,
  oneListShown,
} from "@/lib/views/health/session-issues/one-list";
import {
  loadSessionIssuesSummary,
  type SessionIssuesSummaryModel,
} from "@/lib/views/health/session-issues/summary-row";
import { shareLinkOnPlan } from "@/lib/views/health/share-window";
import { loadTaskEconomics } from "@/lib/views/health/task-economics/load";
import type { TaskEconomicsReport } from "@/lib/views/health/task-economics/model";
import { loadTaskIssues, type TaskIssuesReport } from "@/lib/views/health/task-issues/load";
import { loadPickerSources } from "@/lib/views/sources/load";
import { parseSourceParam, SOURCE_PARAM, sourceParamOf } from "@/lib/views/sources/param";
import { buildTaskList, type TaskListModel } from "@/lib/views/tasks/model";
import { loadTasksInputs } from "@/lib/views/tasks/page-model";
import { loadRootCauses } from "@/lib/views/traces/sentiment/page-load";
import { unavailableSentimentPage } from "@/lib/views/traces/sentiment/page-model";
import { parseRootCauseQuery } from "@/lib/views/traces/sentiment/page-paths";

export const metadata = { title: "Agent health" };

/**
 * Agent health: the Health score and what costs its points. The reading (without
 * example turns: an issue reads its own when it is opened), the decided state of
 * the window, the tasks the issues name and the fixes they open. Each read
 * degrades on its own.
 *
 * Owned (ADR-0004): the project comes from the console scope (the session's
 * organization, a 404 otherwise); the limits and plans from the entitlements port.
 * The importer and the share dialog are the edition's.
 */
export default function AgentHealthPage(props: AgentHealthPageProps) {
  // The page owns its skeleton: the prefetched App Shell shows it on click, before any read.
  return (
    <Suspense fallback={<SummarySkeleton />}>
      <AgentHealthContent {...props} />
    </Suspense>
  );
}

type AgentHealthPageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

async function AgentHealthContent({ params, searchParams }: AgentHealthPageProps) {
  const { projectId } = await params;
  if (!(await dbConfigured())) return <SummaryNoDatabase />;

  const { project, organization, user } = await requireProjectScope(projectId);
  const limits = getAgentHealthLimits(organization);
  const search = await searchParams;
  const windowDays = parseWindowDays(search.days, limits.agentHealthWindowDays);
  // One agent or MCP server of the project (FCI-85); absent, the whole project.
  const source = parseSourceParam(search[SOURCE_PARAM]);
  // Root cause analysis, opened over this page (from task completion): read only then.
  const rootCauseQuery = parseRootCauseQuery(search);
  const distinctId = `project:${project.id}`;
  // The extra reads (tasks, fixes, tiles, issue rows): a slow one hides its block, never the page.
  const extraReadTimeoutMs = supplementaryReadTimeoutMs() ?? undefined;
  // Kept by identity: a model that is this fallback is a failed read, not an empty project.
  const fallbackModel = pendingHealthModel(windowDays);
  const billingEnabled = billingSelfServe(organization);
  const editionUi = await composition.ui?.();
  const importsSlot = editionUi?.HealthImports;
  // What content the traces hold (ADR-0020); null with an unreadable profile, and the page reads as a chat.
  const profile = await projectProfileFor(project.id);
  // Behind `sessionIssues`: its own issues and the session issues in one
  // list, in place of its two sections. Off, nothing is read; a failed read shows the two sections.
  const listedAt = new Date();
  const oneListRead = loadOrFallback<OneIssueListModel | null>({
    operation: "agent_health_one_issue_list",
    timeoutMs: extraReadTimeoutMs,
    distinctId,
    fallback: null,
    load: async () =>
      (await healthOneIssueListEnabled(organization)) && (await sessionIssuesEnabled(organization))
        ? loadOneIssueList({
            projectId: project.id,
            organization,
            windowDays,
            skipWaits: await sessionIssueWaitsEnabled(organization),
            coverage: await sessionIssueCoverageEnabled(organization),
            archive: await issueArchiveEnabled(organization),
            reads: await sessionIssueReadsEnabled(organization),
            agentWork: await sessionIssueAgentEnabled(organization),
            whereabouts: await sentimentAnalysisEnabled(organization),
            now: listedAt,
          })
        : null,
  });
  // Behind `sessionIssues` and `sentimentAnalysis`: the issue that failed or slowed down each task, from
  // the list's own read. Never awaited here: its section and the links to it load after the list, and a
  // failed read hides them.
  const taskIssues = loadOrFallback<TaskIssuesReport | null>({
    operation: "agent_health_task_issues",
    distinctId,
    fallback: null,
    load: async () => {
      if (!(await sentimentAnalysisEnabled(organization))) return null;
      const list = await oneListRead;
      return oneListShown(list)
        ? timed("health.task_issues", () =>
            loadTaskIssues({
              projectId: project.id,
              windowDays,
              page: list.page,
              mayRead: true,
              withExamples: true,
              now: listedAt,
            }),
          )
        : null;
    },
  });
  // A turn opened from one of an issue's tasks; under Root cause analysis the turn is that panel's.
  const issueTurn =
    rootCauseQuery || !search[PEEK_PARAM]
      ? null
      : loadPanelTurn({
          projectId: project.id,
          organization,
          search,
          operation: "agent_health_issue_turn",
        });
  // Behind `sentimentAnalysis`: task economics for Task details, read only while the address opens
  // the panel. Started now and never awaited here, so nothing waits for it; the panel reads it in its
  // own Suspense. A failed read hides the numbers, the charts and the intents.
  const taskEconomics = loadOrFallback<TaskEconomicsReport | null>({
    operation: "agent_health_task_economics",
    distinctId,
    fallback: null,
    load: async () =>
      rootCauseQuery && (await sentimentAnalysisEnabled(organization))
        ? timed("health.task_economics", () => loadTaskEconomics(project.id, windowDays))
        : null,
  });
  const [
    loaded,
    imports,
    share,
    inSupportSession,
    tasks,
    fixes,
    taskCompletion,
    hallucinationRate,
    sessionIssues,
    rootCauses,
    oneList,
    sources,
  ] = await Promise.all([
    loadOrFallback({
      operation: "agent_health_model",
      distinctId,
      fallback: fallbackModel,
      // Example turns are not read with the page: an issue reads its own when opened.
      load: () =>
        timed("health.model", () =>
          loadHealthPageModel(
            {
              projectId: project.id,
              windowDays,
              lowConfidenceFloor: LOW_CONFIDENCE_FLOOR,
              profile,
              ...(source ? { source } : {}),
            },
            process.env.NODE_ENV,
            {
              getLimits: async () => ({ ...limits, agentHealthEvidenceTurns: 0 }),
              // A recent reading of the window is reused; a cold one shows the stored issues
              // now and computes for the next load, so the page never waits on the detectors.
              fixedWindowCache: sharedFixedWindowCache(),
              waitForColdReading: false,
            },
          ),
        ),
    }),
    loadImportState(project.id, importsSlot),
    loadShareState(project.id, editionUi?.HealthShare, limits.agentHealthWindowDays),
    isRestrictedBySupportSession(),
    loadOrFallback<TaskListModel | null>({
      operation: "agent_health_tasks",
      timeoutMs: extraReadTimeoutMs,
      distinctId,
      fallback: null,
      load: () =>
        timed("health.tasks", async () =>
          buildTaskList(await loadTasksInputs(project.id, source ? { source } : {})),
        ),
    }),
    loadOrFallback<Pick<FixesModel, "open" | "applied"> | null>({
      operation: "agent_health_fixes",
      timeoutMs: extraReadTimeoutMs,
      distinctId,
      fallback: null,
      load: () =>
        timed("health.fixes", () =>
          loadFixes({ projectId: project.id, organization, topics: false }),
        ),
    }),
    // Behind `sentimentAnalysis`, with the Root cause analysis it leads to. A failed read hides the row.
    loadOrFallback<TaskCompletionCard | null>({
      operation: "agent_health_task_completion",
      timeoutMs: extraReadTimeoutMs,
      distinctId,
      fallback: null,
      load: async () =>
        (await sentimentAnalysisEnabled(organization))
          ? loadTaskCompletionCard(project.id, windowDays)
          : null,
    }),
    // Behind `hallucinationDetection`, beside task completion. A failed read hides the tile.
    loadOrFallback<HallucinationRateCard | null>({
      operation: "agent_health_hallucination_rate",
      timeoutMs: extraReadTimeoutMs,
      distinctId,
      fallback: null,
      load: async () =>
        (await hallucinationDetectionEnabled(organization))
          ? loadHallucinationRateCard(project.id, windowDays)
          : null,
    }),
    // Behind `sessionIssues`: off, nothing is read. A failed or timed-out read hides the row, never the Summary.
    // The one list shown in its place reads the same events: then this row is not read.
    loadOrFallback<SessionIssuesSummaryModel | null>({
      operation: "agent_health_session_issues_row",
      timeoutMs: extraReadTimeoutMs,
      distinctId,
      fallback: null,
      load: async () =>
        (await sessionIssuesEnabled(organization)) && !oneListShown(await oneListRead)
          ? loadSessionIssuesSummary({
              projectId: project.id,
              windowDays,
              skipWaits: await sessionIssueWaitsEnabled(organization),
              coverage: await sessionIssueCoverageEnabled(organization),
            })
          : null,
    }),
    // Root cause analysis, opened over this page from task completion: read only then.
    rootCauseQuery
      ? loadOrFallback<SummaryRootCauses | null>({
          operation: "agent_health_root_causes",
          distinctId,
          fallback: {
            model: unavailableSentimentPage(project.id, windowDays, rootCauseQuery),
            turn: null,
          },
          load: async () =>
            (await sentimentAnalysisEnabled(organization))
              ? {
                  model: await loadRootCauses({
                    projectId: project.id,
                    windowDays,
                    query: rootCauseQuery,
                  }),
                  turn: await loadPanelTurn({
                    projectId: project.id,
                    organization,
                    search,
                    operation: "agent_health_root_cause_turn",
                  }),
                }
              : null,
        })
      : null,
    oneListRead,
    loadPickerSources(project.id),
  ]);
  // The example allowance, kept for when an issue is opened (the model carries none).
  const model = {
    ...applyPlanLimits(loaded, limits),
    evidenceTurnsPerSignal: turnsPerIssue(limits.agentHealthEvidenceTurns),
  };
  const state = await timed("health.state", () =>
    loadHealthPageState({
      projectId: project.id,
      organizationId: organization.id,
      model,
      modelUnavailable: loaded === fallbackModel,
      // A failed read is unknown, not "no imports": a held one may be in there.
      // Without an edition importer: none, which the state reads as none.
      imports: imports ? imports.list : importsSlot ? null : [],
      planWindowDays: limits.agentHealthWindowDays,
      // An operator's view queues no reading.
      readOnly: inSupportSession,
      ...(source ? { source } : {}),
    }),
  );

  // Before a reading, the state block points at the key onboarding made, or asks for one.
  const hasApiKey = state !== null && state.kind !== "ready" && (await hasUsableApiKey(project.id));

  // Imported runs with no tool calls: read what their spans still say.
  const partial =
    state?.kind === "imported_no_tools"
      ? await loadOrFallback<PartialReading | null>({
          operation: "agent_health_partial_reading",
          distinctId,
          fallback: null,
          load: async () =>
            partialReading(
              await loadPartialFacts(project.id, { now: new Date(), windowDays }),
              windowDays,
            ),
        })
      : null;

  // Tool calls inferred from imported span shape: the Ready page says what was inferred and what is missing.
  // Owned: upstream asks only a project with runs from the one importer that infers them; the
  // edition names its sources, so here any project with imported runs is asked.
  const inferredTools =
    state?.kind === "ready" && (imports?.list.some((item) => item.runsImported > 0) ?? false)
      ? toolCallsInferred(
          await loadOrFallback<InferredToolShare | null>({
            operation: "agent_health_inferred_tools",
            distinctId,
            fallback: null,
            load: () => loadInferredToolShare(project.id, { now: new Date(), windowDays }),
          }),
        )
      : false;

  // Best-effort analytics after the response streams. Never inside an admin
  // support session: the event would describe the operator, or the customer
  // they are viewing as, doing something they did not.
  await afterOutsideSupportSession(() =>
    trackProductEvent(
      "health_viewed",
      { externalId: user.externalId, orgId: organization.id, projectId: project.id },
      {
        has_signals: hasSignals(model),
        capture_level: model.captureLevel,
        ...(state ? { page_state: state.kind } : {}),
        ...(partial ? { partial_reading: true } : {}),
        ...(inferredTools ? { inferred_tools: true } : {}),
      },
    ),
  );

  return (
    <FocusedHealthView
      projectId={project.id}
      projectName={project.name}
      model={model}
      state={state}
      windowOptions={windowOptionsForPlan(limits.agentHealthWindowDays)}
      billingHref={billingEnabled ? `/org/${encodeURIComponent(organization.slug)}/billing` : null}
      lockedPlan={fullAgentHealthPlanName()}
      tasks={tasks}
      fixes={fixes}
      reportHref={healthReportHref(project.id, windowDays)}
      imports={imports}
      importIssues={imports ? importIssues(imports.list, imports.sourceLabel) : null}
      share={share}
      partial={partial}
      inferredTools={inferredTools}
      hasApiKey={hasApiKey}
      taskCompletion={taskCompletion}
      taskEconomics={taskEconomics}
      hallucinationRate={hallucinationRate}
      sessionIssues={sessionIssues}
      oneIssueList={
        oneListShown(oneList)
          ? { ...oneList, fixLinks: fixes ? issueFixLinks(project.id, fixes.open) : null }
          : null
      }
      taskIssues={taskIssues}
      issueTurn={issueTurn}
      rootCauses={rootCauses}
      sourcePicker={<SourcePicker sources={sources} />}
      source={sourceParamOf(source)}
    />
  );
}

/**
 * The project's public link, its window cut to the plan as the public page opens it. A failed
 * read hides sharing, not the page.
 */
async function loadShareState(
  projectId: string,
  slot: EditionUi["HealthShare"],
  planWindowDays: number,
): Promise<SummaryShare | null> {
  if (!slot) return null;
  return loadOrFallback<SummaryShare | null>({
    operation: "agent_health_share_state",
    timeoutMs: supplementaryReadTimeoutMs() ?? undefined,
    distinctId: `project:${projectId}`,
    fallback: null,
    load: async () => {
      const state = await slot.load(projectId);
      return (
        state && {
          ...state,
          link: shareLinkOnPlan(state.link, planWindowDays),
          Dialog: slot.Dialog,
        }
      );
    },
  });
}

/** The project's recent imports. A failed read hides the importer, not the page. */
async function loadImportState(
  projectId: string,
  slot: EditionUi["HealthImports"],
): Promise<SummaryImports | null> {
  if (!slot) return null;
  return loadOrFallback<SummaryImports | null>({
    operation: "agent_health_import_state",
    timeoutMs: supplementaryReadTimeoutMs() ?? undefined,
    distinctId: `project:${projectId}`,
    fallback: null,
    load: async () => ({
      ...(await slot.load(projectId)),
      sourceLabel: slot.sourceLabel,
      Importer: slot.Importer,
    }),
  });
}
