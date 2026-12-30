import { PEEK_PARAM } from "@ratel/design-system/peek";
import { cache } from "react";
import type {
  SummaryImports,
  SummaryRootCauses,
  SummaryShare,
} from "@/components/console/health/v2/SummaryView";
import { loadPanelTurn } from "@/components/console/turn-panel/load";
import type { PanelTurn } from "@/components/console/turn-panel/useTurnPanel";
import { composition } from "@/lib/composition";
import { hasUsableApiKey } from "@/lib/console/has-api-key";
import { type ProjectScope, requireProjectScope } from "@/lib/console/scope/project-scope";
import type { EditionUi } from "@/lib/contracts/composition";
import { timed } from "@/lib/contracts/timing-spans";
import { dbConfigured } from "@/lib/platform/db/request";
import { supplementaryReadTimeoutMs } from "@/lib/platform/db/statement-timeout";
import { getAgentHealthLimits } from "@/lib/platform/entitlements";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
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
  type HealthPageModel,
  LOW_CONFIDENCE_FLOOR,
  parseWindowDays,
} from "@/lib/readings/trace-signals/view";
import { loadFixes } from "@/lib/views/fixes/load";
import type { FixesModel } from "@/lib/views/fixes/types";
import { sharedFixedWindowCache } from "@/lib/views/health/fixed-window-cache";
import {
  type HallucinationRateCard,
  loadHallucinationRateCard,
} from "@/lib/views/health/hallucinations/rate-card";
import { turnsPerIssue } from "@/lib/views/health/issue-examples";
import { loadHealthPageModel, pendingHealthModel } from "@/lib/views/health/page-model";
import type { HealthPageState } from "@/lib/views/health/page-state";
import { loadHealthPageState } from "@/lib/views/health/page-state-load";
import {
  loadTaskCompletionCard,
  type TaskCompletionCard,
} from "@/lib/views/health/root-causes/completion-card";
import {
  healthOneIssueListEnabled,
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
import { issueListOptions } from "@/lib/views/health/task-issues/read";
import { loadPickerSources } from "@/lib/views/sources/load";
import { parseSourceParam, SOURCE_PARAM } from "@/lib/views/sources/param";
import type { ProjectSources } from "@/lib/views/sources/queries";
import { buildTaskList, type TaskListModel } from "@/lib/views/tasks/model";
import { loadTasksInputs } from "@/lib/views/tasks/page-model";
import { loadRootCauses } from "@/lib/views/traces/sentiment/page-load";
import { unavailableSentimentPage } from "@/lib/views/traces/sentiment/page-model";
import { parseRootCauseQuery } from "@/lib/views/traces/sentiment/page-paths";

/**
 * Agent health's reads, started together once per request (React `cache`), none awaited here.
 * The page's sections (the header's sentence and actions, the reading, the score, the issues,
 * what the tasks came to, the session issues row) each await only the reads they draw, so a slow
 * read holds back its own section and never the page. Each read degrades on its own
 * (`loadOrFallback`); a read that still rejects (the scope's not-found) rejects in every section
 * that awaits it, and is caught here so that it never rejects unseen.
 */

export type HealthSearch = Record<string, string | string[] | undefined>;

/** What every read starts from: the scope, the limits and the address. Null without a database. */
export interface HealthBase extends ProjectScope {
  limits: ReturnType<typeof getAgentHealthLimits>;
  search: HealthSearch;
  windowDays: HealthPageModel["windowDays"];
  /** One agent or MCP server of the project (FCI-85); absent, the whole project. */
  source: ReturnType<typeof parseSourceParam>;
  rootCauseQuery: ReturnType<typeof parseRootCauseQuery>;
  distinctId: string;
  editionUi: Awaited<ReturnType<NonNullable<typeof composition.ui>>> | undefined;
}

/** The reading, the imports and the decided state of the window: what the header draws. */
export interface HealthReading {
  model: HealthPageModel;
  state: HealthPageState | null;
  imports: SummaryImports | null;
  inSupportSession: boolean;
}

/** The reading with what the states before one need: what the body's every section is drawn from. */
export interface HealthCore extends HealthReading {
  partial: PartialReading | null;
  inferredTools: boolean;
  hasApiKey: boolean;
}

export interface HealthReads {
  base: Promise<HealthBase | null>;
  /** The reading and the state alone, so the header does not wait for what only the body draws. */
  reading: Promise<HealthReading | null>;
  core: Promise<HealthCore | null>;
  share: Promise<SummaryShare | null>;
  sources: Promise<ProjectSources | null>;
  tasks: Promise<TaskListModel | null>;
  fixes: Promise<Pick<FixesModel, "open" | "applied"> | null>;
  /** Whether a task strip shows at all (`sentimentAnalysis` or `hallucinationDetection`). */
  stripOn: Promise<boolean>;
  /** Whether Root cause analysis can open over the page (`sentimentAnalysis`). */
  rootCausesOn: Promise<boolean>;
  taskCompletion: Promise<TaskCompletionCard | null>;
  hallucinationRate: Promise<HallucinationRateCard | null>;
  oneList: Promise<OneIssueListModel | null>;
  sessionIssues: Promise<SessionIssuesSummaryModel | null>;
  rootCauses: Promise<SummaryRootCauses | null>;
  /** Task economics for Task details, read only while the address opens the panel. */
  taskEconomics: Promise<TaskEconomicsReport | null>;
  /** The issue that failed or slowed down each task, from the list's own read. */
  taskIssues: Promise<TaskIssuesReport | null>;
  /** The turn opened from one of an issue's tasks. */
  issueTurn: Promise<PanelTurn | null>;
}

/** The project's reads for this address, started at once; the same promises for every section. */
export const healthReads = cache(
  (projectId: string, searchParams: Promise<HealthSearch>): HealthReads => {
    const base = readBase(projectId, searchParams);
    const on = <T>(load: (base: HealthBase) => Promise<T>) =>
      base.then((read) => (read ? load(read) : null));
    // The extra reads (tasks, fixes, tiles, issue rows): a slow one hides its block, never the page.
    const extraReadTimeoutMs = supplementaryReadTimeoutMs() ?? undefined;

    const sentiment = on((read) => sentimentAnalysisEnabled(read.organization));
    const hallucinations = on((read) => hallucinationDetectionEnabled(read.organization));
    // Behind `sessionIssues`: its own issues and the session issues in one list, in place of its
    // two sections. Off, nothing is read; a failed read shows the two sections.
    const listedAt = new Date();
    const oneList = on((read) =>
      loadOrFallback<OneIssueListModel | null>({
        operation: "agent_health_one_issue_list",
        timeoutMs: extraReadTimeoutMs,
        distinctId: read.distinctId,
        fallback: null,
        load: async () =>
          (await healthOneIssueListEnabled(read.organization)) &&
          (await sessionIssuesEnabled(read.organization))
            ? loadOneIssueList({
                projectId: read.project.id,
                organization: read.organization,
                windowDays: read.windowDays,
                ...(await issueListOptions(read.organization)),
                now: listedAt,
              })
            : null,
      }),
    );

    const reading = on(readReading);
    const reads: HealthReads = {
      base,
      reading,
      core: Promise.all([base, reading]).then(([read, got]) =>
        read && got ? readCore(read, got) : null,
      ),
      share: on((read) =>
        loadShareState(
          read.project.id,
          read.editionUi?.HealthShare,
          read.limits.agentHealthWindowDays,
        ),
      ),
      sources: on((read) => loadPickerSources(read.project.id)),
      tasks: on((read) =>
        loadOrFallback<TaskListModel | null>({
          operation: "agent_health_tasks",
          timeoutMs: extraReadTimeoutMs,
          distinctId: read.distinctId,
          fallback: null,
          load: () =>
            timed("health.tasks", async () =>
              buildTaskList(
                await loadTasksInputs(read.project.id, read.source ? { source: read.source } : {}),
              ),
            ),
        }),
      ),
      fixes: on((read) =>
        loadOrFallback<Pick<FixesModel, "open" | "applied"> | null>({
          operation: "agent_health_fixes",
          timeoutMs: extraReadTimeoutMs,
          distinctId: read.distinctId,
          fallback: null,
          load: () =>
            timed("health.fixes", () =>
              loadFixes({
                projectId: read.project.id,
                organization: read.organization,
                topics: false,
              }),
            ),
        }),
      ),
      stripOn: Promise.all([sentiment, hallucinations]).then(([one, two]) => !!one || !!two),
      rootCausesOn: sentiment.then((on) => !!on),
      // Behind `sentimentAnalysis`, with the Root cause analysis it leads to. A failed read hides the row.
      taskCompletion: on((read) =>
        loadOrFallback<TaskCompletionCard | null>({
          operation: "agent_health_task_completion",
          timeoutMs: extraReadTimeoutMs,
          distinctId: read.distinctId,
          fallback: null,
          load: async () =>
            (await sentimentAnalysisEnabled(read.organization))
              ? timed("health.task_completion", () =>
                  loadTaskCompletionCard(read.project.id, read.windowDays),
                )
              : null,
        }),
      ),
      // Behind `hallucinationDetection`, beside task completion. A failed read hides the tile.
      hallucinationRate: on((read) =>
        loadOrFallback<HallucinationRateCard | null>({
          operation: "agent_health_hallucination_rate",
          timeoutMs: extraReadTimeoutMs,
          distinctId: read.distinctId,
          fallback: null,
          load: async () =>
            (await hallucinationDetectionEnabled(read.organization))
              ? timed("health.hallucination_rate", () =>
                  loadHallucinationRateCard(read.project.id, read.windowDays),
                )
              : null,
        }),
      ),
      oneList,
      // Behind `sessionIssues`: off, nothing is read. A failed or timed-out read hides the row,
      // never the Summary. The one list shown in its place reads the same events: then this row
      // is not read.
      sessionIssues: on((read) =>
        loadOrFallback<SessionIssuesSummaryModel | null>({
          operation: "agent_health_session_issues_row",
          timeoutMs: extraReadTimeoutMs,
          distinctId: read.distinctId,
          fallback: null,
          load: async () =>
            (await sessionIssuesEnabled(read.organization)) && !oneListShown(await oneList)
              ? loadSessionIssuesSummary({
                  projectId: read.project.id,
                  windowDays: read.windowDays,
                  skipWaits: await sessionIssueWaitsEnabled(read.organization),
                  coverage: await sessionIssueCoverageEnabled(read.organization),
                })
              : null,
        }),
      ),
      // Root cause analysis, opened over this page from task completion: read only then.
      rootCauses: on((read) => readRootCauses(read)),
      // Behind `sentimentAnalysis`. A failed read hides the numbers, the charts and the intents.
      taskEconomics: on((read) =>
        loadOrFallback<TaskEconomicsReport | null>({
          operation: "agent_health_task_economics",
          distinctId: read.distinctId,
          fallback: null,
          load: async () =>
            read.rootCauseQuery && (await sentimentAnalysisEnabled(read.organization))
              ? timed("health.task_economics", () =>
                  loadTaskEconomics(read.project.id, read.windowDays),
                )
              : null,
        }),
      ),
      // Behind `sessionIssues` and `sentimentAnalysis`. The sections that draw it never wait for
      // it: the issues and the links to them join when it lands, and a failed read hides them.
      taskIssues: on((read) =>
        loadOrFallback<TaskIssuesReport | null>({
          operation: "agent_health_task_issues",
          distinctId: read.distinctId,
          fallback: null,
          load: async () => {
            if (!(await sentimentAnalysisEnabled(read.organization))) return null;
            const list = await oneList;
            return oneListShown(list)
              ? timed("health.task_issues", () =>
                  loadTaskIssues({
                    projectId: read.project.id,
                    windowDays: read.windowDays,
                    page: list.page,
                    mayRead: true,
                    withExamples: true,
                    now: listedAt,
                  }),
                )
              : null;
          },
        }),
      ),
      // Under Root cause analysis the turn is that panel's.
      issueTurn: on(async (read) =>
        read.rootCauseQuery || !read.search[PEEK_PARAM]
          ? null
          : loadPanelTurn({
              projectId: read.project.id,
              organization: read.organization,
              search: read.search,
              operation: "agent_health_issue_turn",
            }),
      ),
    };
    // Each read is awaited by a section; none may reject unseen before its section runs.
    for (const read of Object.values(reads)) (read as Promise<unknown>).catch(() => {});
    return reads;
  },
);

async function readBase(
  projectId: string,
  searchParams: Promise<HealthSearch>,
): Promise<HealthBase | null> {
  if (!(await dbConfigured())) return null;
  const [scope, search, editionUi] = await Promise.all([
    requireProjectScope(projectId),
    searchParams,
    composition.ui?.(),
  ]);
  const limits = getAgentHealthLimits(scope.organization);
  return {
    ...scope,
    limits,
    search,
    windowDays: parseWindowDays(search.days, limits.agentHealthWindowDays),
    source: parseSourceParam(search[SOURCE_PARAM]),
    rootCauseQuery: parseRootCauseQuery(search),
    distinctId: `project:${scope.project.id}`,
    editionUi,
  };
}

/**
 * The reading (without example turns: an issue reads its own when it is opened), the imports and
 * the decided state of the window.
 */
async function readReading(base: HealthBase): Promise<HealthReading> {
  const { project, organization, limits, windowDays, source, distinctId } = base;
  const importsSlot = base.editionUi?.HealthImports;
  // Kept by identity: a model that is this fallback is a failed read, not an empty project.
  const fallbackModel = pendingHealthModel(windowDays);
  const [loaded, imports, inSupportSession] = await Promise.all([
    loadOrFallback({
      operation: "agent_health_model",
      distinctId,
      fallback: fallbackModel,
      // Example turns are not read with the page: an issue reads its own when opened.
      load: async () => {
        // What content the traces hold (ADR-0020); null with an unreadable profile, and the page reads as a chat.
        const profile = await projectProfileFor(project.id);
        return timed("health.model", () =>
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
        );
      },
    }),
    loadImportState(project.id, importsSlot),
    isRestrictedBySupportSession(),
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
  return { model, state, imports, inSupportSession };
}

/** What the states before a reading need, and what the Ready page says of imported runs. */
async function readCore(base: HealthBase, reading: HealthReading): Promise<HealthCore> {
  const { project, windowDays, distinctId } = base;
  const { state, imports } = reading;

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

  return { ...reading, partial, inferredTools, hasApiKey };
}

/** Root cause analysis, read only when the address opens it over the page. */
async function readRootCauses(base: HealthBase): Promise<SummaryRootCauses | null> {
  const { project, organization, windowDays, rootCauseQuery, search, distinctId } = base;
  if (!rootCauseQuery) return null;
  return loadOrFallback<SummaryRootCauses | null>({
    operation: "agent_health_root_causes",
    distinctId,
    fallback: {
      model: unavailableSentimentPage(project.id, windowDays, rootCauseQuery),
      turn: null,
    },
    load: async () =>
      (await sentimentAnalysisEnabled(organization))
        ? {
            model: await timed("health.root_causes", () =>
              loadRootCauses({
                projectId: project.id,
                windowDays,
                query: rootCauseQuery,
              }),
            ),
            turn: await loadPanelTurn({
              projectId: project.id,
              organization,
              search,
              operation: "agent_health_root_cause_turn",
            }),
          }
        : null,
  });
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
