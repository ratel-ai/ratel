import { z } from "zod";
import { agentHref } from "@/lib/agents/paths";
import { composition } from "@/lib/composition/ports";
import { scheduleProjectDrain } from "@/lib/jobs/route-helpers";
import { enqueueBuildTraceTurnsJob } from "@/lib/ledger/turns/queries";
import type { TurnSourceFilter } from "@/lib/ledger/types";
import { isProjectBound, type McpAuthContext } from "@/lib/mcp/auth";
import { McpOperationError, notFound } from "@/lib/mcp/errors";
import {
  type ContentAccessDeps,
  contentHint,
  mayReadContent,
  readContentOptIn,
  withheldMarker,
} from "@/lib/mcp/operations/content-access";
import { projectScoped, sourceOf, sourceParams, uuidParam } from "@/lib/mcp/operations/params";
import {
  defaultTaskIssuesDeps,
  issueTasksView,
  type TaskIssuesDeps,
  taskIssuesOf,
  taskTotalsView,
} from "@/lib/mcp/operations/task-issues";
import { defineOperation, type McpOperation, type OperationContext } from "@/lib/mcp/registry";
import { capRows, limitParam, round, TruncationTracker } from "@/lib/mcp/serialize";
import { resolveWindow, windowParams } from "@/lib/mcp/windows";
import { withStatementTimeout } from "@/lib/platform/db/statement-timeout";
import {
  type AgentHealthLimits,
  billingSelfServe,
  getAgentHealthLimits,
} from "@/lib/platform/entitlements";
import { getLogger } from "@/lib/platform/logger";
import type { Organization } from "@/lib/platform/organizations";
import { getOrganizationByProjectId } from "@/lib/platform/organizations";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { trackServerEvent } from "@/lib/platform/telemetry";
import {
  enqueueAssignTopicsJob,
  lastTopicReadingActivity,
  TOPIC_READING_COOLDOWN_MS,
} from "@/lib/readings/topics/queries";
import { causeSentence, ruledOutSentence } from "@/lib/readings/trace-problems/cause-copy";
import { problemLabel, problemSummary } from "@/lib/readings/trace-problems/copy";
import { PROBLEM_GROUP_LABELS, PROBLEM_GROUPS } from "@/lib/readings/trace-problems/groups";
import { signalsTitle } from "@/lib/readings/trace-signals/claims";
import { coverageRuns } from "@/lib/readings/trace-signals/coverage";
import { DISMISSABLE_KINDS, isDismissable } from "@/lib/readings/trace-signals/dismiss";
import { gainOf, type HealthScoreView } from "@/lib/readings/trace-signals/health-score";
import { sentimentAnalysisEnabled } from "@/lib/readings/trace-signals/outcomes/gate";
import { projectProfileFor } from "@/lib/readings/trace-signals/profile-store";
import type { ReadProfile } from "@/lib/readings/trace-signals/project-profile";
import { type RunTrigger, setSignalDismissed } from "@/lib/readings/trace-signals/signals/queries";
import {
  agentHealthHref,
  applyPlanLimits,
  type EvidenceTurn,
  type FlowModel,
  type HealthPageModel,
  type HealthTile,
  healthReadiness,
  type NoToolCalls,
  parseWindowDays,
  type SignalView,
  turnTracesHref,
  type WindowDays,
  windowOptionsForPlan,
} from "@/lib/readings/trace-signals/view";
import { abilityFixId } from "@/lib/views/fixes/ability-fixes";
import { issueHref } from "@/lib/views/fixes/href";
import { agentHealthEnabled, toIngestFlagOrganization } from "@/lib/views/health/agent-health-flag";
import { pageGap, signalsForGap } from "@/lib/views/health/data-gaps-model";
import { sharedFixedWindowCache } from "@/lib/views/health/fixed-window-cache";
import { importIssues } from "@/lib/views/health/import-issues";
import type { ImportSummary } from "@/lib/views/health/imports-types";
import {
  type ExampleLimits,
  type IssueExamples,
  MAX_ISSUES_PER_REQUEST,
  readIssueExamples,
  turnsPerIssue,
} from "@/lib/views/health/issue-examples";
import type { FoundIssueRow } from "@/lib/views/health/issue-judge/found-rows";
import { foundByAgent } from "@/lib/views/health/issue-judge/found-rows";
import {
  sessionIssueAgentEnabled,
  sessionIssueJudgeEnabled,
  sessionIssueReadsEnabled,
} from "@/lib/views/health/issue-judge/gate";
import { type ReadIssueRow, readByModel } from "@/lib/views/health/issue-judge/read-questions";
import {
  checkSentence,
  findingMark,
  INVESTIGATION_LINK,
  type ShownFinding,
} from "@/lib/views/health/issue-judge/shown";
import { type IssueRow, issueRows, issuesLine } from "@/lib/views/health/issue-rows";
import { abilityFixable } from "@/lib/views/health/missing-abilities/model";
import { loadHealthPageModel, pendingHealthModel } from "@/lib/views/health/page-model";
import {
  type HealthPageState,
  READING_REQUEST_COOLDOWN_MS,
  summaryState,
} from "@/lib/views/health/page-state";
import { healthStateCopy } from "@/lib/views/health/page-state-copy";
import { loadHealthPageState, type PageStateInput } from "@/lib/views/health/page-state-load";
import { requestHealthReading } from "@/lib/views/health/reading-request";
import {
  loadSelfCorrectionsCard,
  type SelfCorrectionsCardModel,
  unavailableSelfCorrectionsCard,
} from "@/lib/views/health/self-corrections/card";
import {
  loadSelfCorrectionsPage,
  type SelfCorrectionsPageRequest,
} from "@/lib/views/health/self-corrections/page-load";
import type { SelfCorrectionsPageModel } from "@/lib/views/health/self-corrections/page-model";
import { selfCorrectionsHref } from "@/lib/views/health/self-corrections/paths";
import {
  type ArchivedHealthIssue,
  loadArchivedHealthIssues,
} from "@/lib/views/health/session-issues/archived";
import {
  healthOneIssueListEnabled,
  issueArchiveEnabled,
  sessionIssueCoverageEnabled,
  sessionIssuesEnabled,
  sessionIssueWaitsEnabled,
} from "@/lib/views/health/session-issues/gate";
import {
  loadProblemsPage,
  type ProblemsPageRequest,
} from "@/lib/views/health/session-issues/page-load";
import type {
  ProblemsPageModel,
  IssueRow as SessionIssueRow,
} from "@/lib/views/health/session-issues/page-model";
import {
  DEFAULT_PROBLEMS_QUERY,
  healthPeekHref,
  problemsHref,
} from "@/lib/views/health/session-issues/paths";
import type { TaskIssuesReport } from "@/lib/views/health/task-issues/load";
import { taskIssuesEnabled } from "@/lib/views/health/task-issues/read";
import { isHealthUnlocked } from "@/lib/views/health/unlock";
import { chainFolding } from "@/lib/views/health/workflows-view";
import { askCopy } from "@/lib/views/project-profile/copy";
import { stepReading } from "@/lib/views/run-steps/step-reading";
import type { RunStepView } from "@/lib/views/run-steps/step-view";

/**
 * Agent health over MCP: the Summary page (`get_agent_health`), an issue's
 * example turns (`list_issue_examples`), hiding a slow tool as slow by design
 * (`set_health_signal_hidden`), asking for a fresh reading of health or intents
 * (`request_analysis`), the Self-corrections page (`get_self_corrections`) and
 * the Session issues page (`get_session_issues`, behind `sessionIssues`).
 *
 * Each reads through the same `lib/**` functions as its console page and
 * applies the same gates and plan limits: `agentHealthEnabled`, the window cut
 * to `agentHealthWindowDays`, the issue list cut to `agentHealthSignalsShown`
 * and example turns cut to `turnsPerIssue`. A read never asks for work: where
 * the page would request a reading on view, this says so and points at
 * `request_analysis`. Search words and the agent's phrases are captured text,
 * returned only to a caller that may read it (`mayReadContent`).
 */

const logger = getLogger("mcp/health");

export interface HealthOperationDeps extends ContentAccessDeps, TaskIssuesDeps {
  getOrganization: (projectId: string) => Promise<Organization | null>;
  agentHealthEnabled: (projectId: string, organization: Organization) => Promise<boolean>;
  /** The page's reading without example turns; null when it could not be read (the page's fallback). */
  loadHealthModel: (
    projectId: string,
    windowDays: WindowDays,
    limits: AgentHealthLimits,
    profile?: ReadProfile | null,
    /** `since`/`until` of the call: the window the reading reads. */
    range?: { since: Date; until: Date },
    /** One source of the project (FCI-83); absent, the whole project. */
    source?: TurnSourceFilter,
  ) => Promise<HealthPageModel | null>;
  /**
   * What content the traces hold (ADR-0020), as the page reads it: null when unreadable. Optional: absent, no profile.
   */
  loadProfile?: (projectId: string, organizationId: string) => Promise<ReadProfile | null>;
  /** The project's recent imports; null when they could not be read (unknown, not none). */
  listImports: (projectId: string) => Promise<ImportSummary[] | null>;
  /**
   * How the edition names import sources ("LangSmith"), as the page's copy does; optional, and
   * without it a source is its id, capitalized.
   */
  importSourceLabels?: () => Promise<Readonly<Record<string, string>>>;
  loadPageState: (input: PageStateInput) => Promise<HealthPageState | null>;
  readIssueExamples: (
    projectId: string,
    ids: readonly string[],
    limits: ExampleLimits,
  ) => Promise<IssueExamples[]>;
  setSignalDismissed: (
    input: Parameters<typeof setSignalDismissed>[0],
  ) => Promise<{ id: string; kind: string } | null>;
  requestHealthReading: typeof requestHealthReading;
  /** The build a health reading rides on (`requestHealthReading`'s own default). */
  enqueueBuild: (projectId: string, reading: RunTrigger) => Promise<{ id: string } | null>;
  enqueueAssignTopicsJob: (projectId: string) => Promise<{ id: string } | null>;
  /** The latest an intents reading was queued or finished since then; null when none was. */
  lastTopicReadingActivity: (projectId: string, since: Date) => Promise<Date | null>;
  scheduleProjectDrain: (projectId: string) => void;
  loadSelfCorrectionsPage: (
    request: SelfCorrectionsPageRequest,
  ) => Promise<SelfCorrectionsPageModel>;
  loadSelfCorrectionsCard: (
    projectId: string,
    windowDays: WindowDays,
    profile?: ReadProfile | null,
  ) => Promise<SelfCorrectionsCardModel>;
  /** Whether Session issues is on for the project's organization, as its page decides. */
  sessionIssuesEnabled: (organization: Organization) => Promise<boolean>;
  /** Whether Session issues leaves waiting and delegating tools out, as its page decides; not asked when left out. */
  sessionIssueWaitsEnabled?: (organization: Organization) => Promise<boolean>;
  /** Whether get_session_issues shows more, as the page does (`sessionIssues`). */
  sessionIssueCoverageEnabled?: (organization: Organization) => Promise<boolean>;
  /** The Session issues page's own read; it throws when the window could not be read. */
  loadSessionIssues: (request: ProblemsPageRequest) => Promise<ProblemsPageModel>;
  /** Whether archiving is on (`sessionIssues`): archived issues leave the list. Not asked when left out (off). */
  issueArchiveEnabled?: (organization: Organization) => Promise<boolean>;
  /** Whether the issue judge's findings show (`sessionIssueModel`). Not asked when left out (off). */
  sessionIssueJudgeEnabled?: (organization: Organization) => Promise<boolean>;
  /** Whether the Project Agent's work shows (`sessionIssueModel`). Not asked when left out (off). */
  sessionIssueAgentEnabled?: (organization: Organization) => Promise<boolean>;
  /** Whether the questions a model read over the runs show (`sessionIssueModel`). Not asked when left out (off). */
  sessionIssueReadsEnabled?: (organization: Organization) => Promise<boolean>;
  /**
   * Whether Agent health lists the session issues itself (`sessionIssues`): then the answer's
   * `href` is Agent health, since the Session issues list is gone. Not asked when left out (off).
   */
  healthOneIssueListEnabled?: (organization: Organization) => Promise<boolean>;
  /** Whether tasks are matched to the issues (`sessionIssues` and `sentimentAnalysis`). Not asked when left out (off). */
  taskIssuesEnabled?: (organization: Organization) => Promise<boolean>;
  /** Agent health's archived issues, for get_session_issues with includeArchived. */
  loadArchivedHealthIssues?: (projectId: string) => Promise<ArchivedHealthIssue[]>;
  trackServerEvent: typeof trackServerEvent;
  now: () => Date;
}

export const defaultHealthDeps: HealthOperationDeps = {
  getOrganization: (projectId) => getOrganizationByProjectId(projectId),
  agentHealthEnabled: (projectId, organization) =>
    agentHealthEnabled(projectId, toIngestFlagOrganization(organization)),
  loadProfile: (projectId) => projectProfileFor(projectId),
  loadHealthModel: (projectId, windowDays, limits, profile = null, range, source) =>
    loadOrFallback<HealthPageModel | null>({
      operation: "mcp_agent_health_model",
      distinctId: `project:${projectId}`,
      fallback: null,
      // As the page reads it: example turns are read per issue (list_issue_examples).
      load: () =>
        loadHealthPageModel(
          { projectId, windowDays, profile, range, ...(source ? { source } : {}) },
          process.env.NODE_ENV,
          {
            getLimits: async () => ({ ...limits, agentHealthEvidenceTurns: 0 }),
            // A recent reading of the window is reused; a cold one is waited for.
            fixedWindowCache: sharedFixedWindowCache(),
          },
        ),
    }),
  listImports: (projectId) =>
    loadOrFallback<ImportSummary[] | null>({
      operation: "mcp_agent_health_imports",
      distinctId: `project:${projectId}`,
      fallback: null,
      // Owned: imports are the edition's (`EditionUi.HealthImports`); without them, none.
      load: async () => {
        const slot = (await composition.ui?.())?.HealthImports;
        return slot ? [...(await slot.load(projectId)).list] : [];
      },
    }),
  importSourceLabels: async () => (await composition.ui?.())?.HealthImports?.sourceLabel ?? {},
  loadPageState: (input) => loadHealthPageState(input),
  readIssueExamples: (projectId, ids, limits) =>
    withStatementTimeout((db) => readIssueExamples(db, projectId, ids, limits), {
      operation: "agent_health_issue_examples",
    }),
  setSignalDismissed: (input) => setSignalDismissed(input),
  requestHealthReading,
  enqueueBuild: (projectId, reading) =>
    enqueueBuildTraceTurnsJob(projectId, undefined, { reading }),
  enqueueAssignTopicsJob: (projectId) => enqueueAssignTopicsJob(projectId),
  lastTopicReadingActivity: (projectId, since) =>
    withStatementTimeout((db) => lastTopicReadingActivity(projectId, since, db), {
      operation: "mcp_topic_reading_cooldown",
    }),
  scheduleProjectDrain: (projectId) => scheduleProjectDrain(projectId),
  loadSelfCorrectionsPage: (request) => loadSelfCorrectionsPage(request),
  loadSelfCorrectionsCard: (projectId, windowDays, profile = null) =>
    loadOrFallback({
      operation: "mcp_self_corrections_card",
      distinctId: `project:${projectId}`,
      fallback: unavailableSelfCorrectionsCard(projectId, windowDays),
      load: () => loadSelfCorrectionsCard(projectId, windowDays, undefined, profile),
    }),
  sessionIssuesEnabled: (organization) => sessionIssuesEnabled(organization),
  sessionIssueWaitsEnabled: (organization) => sessionIssueWaitsEnabled(organization),
  sessionIssueCoverageEnabled: (organization) => sessionIssueCoverageEnabled(organization),
  loadSessionIssues: (request) => loadProblemsPage(request),
  sessionIssueJudgeEnabled: (organization) => sessionIssueJudgeEnabled(organization),
  sessionIssueAgentEnabled: (organization) => sessionIssueAgentEnabled(organization),
  sessionIssueReadsEnabled: (organization) => sessionIssueReadsEnabled(organization),
  issueArchiveEnabled: (organization) => issueArchiveEnabled(organization),
  healthOneIssueListEnabled: (organization) => healthOneIssueListEnabled(organization),
  taskIssuesEnabled: (organization) => taskIssuesEnabled(organization),
  ...defaultTaskIssuesDeps,
  loadArchivedHealthIssues: (projectId) =>
    withStatementTimeout((db) => loadArchivedHealthIssues(projectId, db), {
      operation: "mcp_archived_health_issues",
    }),
  trackServerEvent,
  now: () => new Date(),
  contentOptIn: readContentOptIn,
};

/** Who acted, as stored rows and events name them: `project:<id>` for a key, the Clerk id for OAuth. */
export function mcpActor(auth: McpAuthContext, projectId: string): string {
  return isProjectBound(auth) ? `project:${projectId}` : auth.externalUserId;
}

/** The analytics context of an MCP write, as `loop/index.ts` builds it. */
export function mcpEventContext(ctx: OperationContext) {
  const orgId = ctx.organizationId ? { orgId: ctx.organizationId } : {};
  return isProjectBound(ctx.auth)
    ? { projectId: ctx.projectId, ...orgId }
    : { externalId: ctx.auth.externalUserId, projectId: ctx.projectId, ...orgId };
}

export const windowDaysParam = z
  .union([z.literal(7), z.literal(30), z.literal(90)])
  .default(7)
  .describe(
    "Days to read: 7, 30 or 90. A window longer than the plan includes falls back to the longest it does.",
  );

const FLOW_NODES = 15;
const FLOW_EDGES = 20;
const FLOW_PATHS = 10;
const STEPS_PER_TURN = 20;
const QUERY_CHARS = 200;
const PHRASE_CHARS = 120;
const SECTION_ROWS = 8;

async function requireOrganization(
  deps: HealthOperationDeps,
  projectId: string,
): Promise<Organization> {
  const organization = await deps.getOrganization(projectId);
  if (!organization) throw notFound("project");
  return organization;
}

/** Agent health is decided per project, as the page decides it; off, the page does not exist. */
async function requireAgentHealth(
  deps: HealthOperationDeps,
  projectId: string,
): Promise<Organization> {
  const organization = await requireOrganization(deps, projectId);
  if (!(await deps.agentHealthEnabled(projectId, organization))) {
    throw new McpOperationError("forbidden", "Agent health is not available for this project.", {
      reason: "agent_health_off",
    });
  }
  return organization;
}

/** Session issues is decided for the project's organization, as its page decides it; off, the page does not exist. */
async function requireSessionIssues(
  deps: HealthOperationDeps,
  projectId: string,
): Promise<Organization> {
  const organization = await requireOrganization(deps, projectId);
  if (!(await deps.sessionIssuesEnabled(organization))) {
    throw new McpOperationError("forbidden", "Session issues is not on for this project.", {
      reason: "session_issues_off",
    });
  }
  return organization;
}

/**
 * One row of the Session issues list. The summary and the evidence are written
 * from the calls and can quote an error's message, so they follow the captured
 * content rule; the name, the counts and the waste are figures.
 */
/** A shown finding, marked as a model's words; a Project Agent's links to its investigation. */
function findingView(finding: ShownFinding, projectId: string) {
  return {
    writtenBy: findingMark(finding),
    problem: finding.problem,
    cause: finding.cause,
    check: checkSentence(finding.counts),
    counts: finding.counts,
    fix: finding.fix,
    ...(finding.agentThreadId
      ? {
          investigation: {
            label: INVESTIGATION_LINK,
            threadId: finding.agentThreadId,
            href: agentHref(projectId, finding.agentThreadId),
          },
        }
      : {}),
  };
}

/** An issue Ratel's agent found (`sessionIssueModel`): not counted in calls; its words only with content allowed. */
function foundIssueView(row: FoundIssueRow, content: boolean, projectId: string) {
  return {
    id: row.id,
    group: row.group,
    foundBy: foundByAgent(row.yes, row.asked),
    runsYes: row.yes,
    runsAsked: row.asked,
    countedInCalls: false,
    tier: row.finding ? "supported" : "hypothesis",
    sessionIds: row.sessionIds,
    lastSeenAt: row.lastSeenAt,
    ...(content
      ? {
          title: row.title,
          problem: row.problem,
          ...(row.finding ? { finding: findingView(row.finding, projectId) } : {}),
        }
      : {}),
  };
}

/** A question a model read over the runs: Ratel's own words, so it shows without content. */
function readIssueView(row: ReadIssueRow) {
  return {
    id: row.id,
    group: row.group,
    statement: row.statement,
    readBy: readByModel(row.yes, row.asked),
    runsYes: row.yes,
    runsAsked: row.asked,
    countedInCalls: false,
    tier: "hypothesis",
    sessionIds: row.sessionIds,
    lastSeenAt: row.lastSeenAt,
  };
}

function sessionIssueView(issue: SessionIssueRow, content: boolean, projectId: string) {
  return {
    id: issue.id,
    kind: issue.kind,
    label: problemLabel(issue),
    group: issue.group,
    severity: issue.severity,
    tools: issue.toolIds,
    sessions: issue.sessions,
    occurrences: issue.occurrences,
    calls: issue.calls,
    wasteShare: issue.waste ? round(issue.waste.share) : null,
    wastedCalls: issue.waste?.wastedCalls ?? null,
    lastSeenAt: new Date(issue.lastSeenAt).toISOString(),
    // How sure the cause is: verified (its fix measured as working), supported, or hypothesis.
    ...(issue.tier ? { tier: issue.tier } : {}),
    ...(content
      ? {
          summary: problemSummary(issue),
          // The cause a contrast of the issue's runs with the others found, and what it ruled out.
          ...(issue.cause && issue.tier !== "hypothesis"
            ? {
                ...(issue.cause.cause ? { cause: causeSentence(issue, issue.cause.cause) } : {}),
                ruledOut: issue.cause.ruledOut.map((entry) => ruledOutSentence(issue, entry)),
              }
            : {}),
          // What the issue judge found and proved (sessionIssueModel), marked as a model's words.
          ...(issue.finding ? { finding: findingView(issue.finding, projectId) } : {}),
          ...(issue.evidence
            ? {
                evidence: {
                  scope: issue.evidence.scope,
                  effect: issue.evidence.effect,
                  cause: issue.evidence.cause,
                  control: issue.evidence.control,
                  change: issue.evidence.change.text,
                },
              }
            : {}),
        }
      : {}),
  };
}

/** What people ask for and the agent cannot do: the rows of Agent health, counted in tasks. */
function missingAbilitiesData(report: TaskIssuesReport, fromKey: boolean) {
  const { abilities } = report;
  return {
    issues: abilities.rows.map((row) => ({
      // The id is a hash of the ability: a key that may not read the ability gets neither.
      id: fromKey && row.withheld ? null : row.id,
      kind: row.kind,
      group: row.group,
      title: row.title,
      ability: row.ability,
      tasks: row.tasks,
      sessions: row.sessions,
      lastSeenAt: row.lastSeenAt,
      fix: { what: row.suggestion.what, steps: row.suggestion.steps },
      // The same fix in list_fixes; null when it names no tool to build.
      fixId: abilityFixable(row) && !(fromKey && row.withheld) ? abilityFixId(row.id) : null,
      ...issueTasksView(report, row.id),
    })),
    belowMinimum: abilities.belowMinimum,
    tasks: abilities.tasks,
    partial: abilities.partial,
  };
}

function tileView(tile: HealthTile) {
  return {
    key: tile.key,
    label: tile.label,
    value: round(tile.value),
    unit: tile.unit,
    interval: tile.interval
      ? { low: round(tile.interval.low), high: round(tile.interval.high) }
      : null,
    sub: tile.sub,
    delta: round(tile.delta),
    upIsGood: tile.upIsGood,
    tier: tile.tier,
    n: tile.n,
  };
}

/**
 * The Health score as the page shows it (`components/health/v2/HealthScore.tsx`),
 * without its per-issue parts: each issue carries its own `points` instead.
 */
function scoreView(score: HealthScoreView) {
  return {
    value: score.value,
    band: score.band,
    change: score.change,
    trend: score.trend,
    outcome: round(score.outcome),
    pillars: score.pillars.map((reading) => ({
      pillar: reading.pillar,
      good: round(reading.good),
      n: reading.n,
    })),
    issueScore: score.issueScore,
    topGain: score.topGain,
    lost: score.lost,
    issues: score.issues,
  };
}

/** What a row is about, in a few words: "18 tools", "refund_payment, get_order +3", "Whole project". */
export function rowAbout(row: Pick<IssueRow, "tools" | "scope">): string | null {
  if (row.tools.count) return row.tools.count;
  const named = row.tools.shown.map((names) => names.join(" → ")).join(", ");
  if (named) return row.tools.more > 0 ? `${named} +${row.tools.more}` : named;
  return row.scope;
}

/**
 * One row of the page's Issues list (`components/health/v2/issue-rows.ts`): a
 * kind of issue with the issues it stands for, without the links only the
 * console can follow.
 */
function rowView(row: IssueRow) {
  return {
    key: row.key,
    kind: row.kind,
    title: row.title,
    tone: row.tone,
    tools: row.tools,
    scope: row.scope,
    about: rowAbout(row),
    figure: row.figure,
    memberIds: row.memberIds,
    /** Points fixing every issue of the row wins back; null without a score, or when it is too early to call. */
    points: row.points ?? null,
  };
}

/**
 * What the health view reads from a result's `view` (OperationResult.view, in
 * `_meta`): the Health score and the Issues list as the page shows them. Only
 * for a view, so the agent's result is exactly main's, flag or not.
 */
export interface HealthScoreViewData {
  kind: "health_score";
  /** Null when no reading is scored yet, or when a gap in the data hides it on the page. */
  score: ReturnType<typeof scoreView> | null;
  /** Whole points fixing each issue alone wins back now, by issue id. */
  points: Record<string, number>;
  /** The page's rows, in its order: one per kind of issue, then the ones too early to call. */
  rows: ReturnType<typeof rowView>[];
  /** The page's line over them: "9 issues across 17 tools, most points first." */
  line: string;
  /** The reading is early: the page marks the score "Calculating" and shows no change or trend against a full reading. */
  early: boolean;
  /** How far the early reading has got; null when it is not early, or the count failed. */
  progress: HealthPageModel["earlyProgress"] | null;
}

/**
 * The page's own score and rows (`Ready` in `components/health/v2/SummaryView.tsx`),
 * through the same functions with the same inputs, so the card and the page
 * cannot disagree: a gap in the data hides the run-based issues and the score
 * over them, issues group by kind, and a row is worth what fixing all of it
 * wins back. Tasks and fixes only add links to a row, which the card leaves out.
 * While the page shows a state instead of a reading (`notReady`, its words), the
 * view has no score and no rows either, and its line is the state's.
 */
function healthScoreViewData(
  projectId: string,
  model: HealthPageModel,
  notReady: { title: string; body: string } | null,
): HealthScoreViewData & Record<string, unknown> {
  if (notReady)
    return {
      kind: "health_score",
      score: null,
      points: {},
      rows: [],
      line: [notReady.title, notReady.body]
        .filter(Boolean)
        .map((part) => (/[.!?]$/.test(part) ? part : `${part}.`))
        .join(" "),
      early: false,
      progress: null,
    };
  const gap = pageGap(model);
  const score = gap ? null : (model.score ?? null);
  const signals = signalsForGap(model.signals, gap);
  const rows = issueRows({
    projectId,
    signals,
    tooEarly: model.tooEarly,
    folding: chainFolding(model.workflows),
    tasks: [],
    fixes: null,
    score,
  });
  return {
    kind: "health_score",
    score: score ? scoreView(score) : null,
    points: score
      ? Object.fromEntries(signals.map((signal) => [signal.id, gainOf(score, [signal.id])]))
      : {},
    rows: rows.map(rowView),
    line: issuesLine(rows, signals),
    early: model.earlyReading === true,
    progress: model.earlyProgress ?? null,
  };
}

function signalRow(projectId: string, signal: SignalView, tracker: TruncationTracker) {
  return {
    id: signal.id,
    kind: signal.kind,
    title: signalsTitle(signal.kind, [signal]),
    claim: tracker.text(signal.claim, 400),
    cost: signal.cost,
    whatToDo: tracker.text(signal.fix, 400),
    figure: signal.figure.display,
    caveat: signal.caveat,
    subject: {
      kind: signal.subject.kind,
      label: signal.subject.label,
      tools: signal.subject.chips.map((chip) => ({ id: chip.id, label: chip.label })),
    },
    tier: signal.tier,
    severity: round(signal.severity),
    impact: signal.impact,
    n: signal.n,
    hideable: isDismissable(signal.kind),
    firstSeenAt: signal.firstSeenAt,
    lastSeenAt: signal.lastSeenAt,
    href: issueHref(projectId, signal.id),
  };
}

/** The flow map, its busiest nodes, edges and journeys only. */
function flowView(flow: FlowModel, tracker: TruncationTracker) {
  const nodes = tracker.take(
    capRows(
      [...flow.nodes].sort((a, b) => b.invocations - a.invocations),
      FLOW_NODES,
    ),
  );
  const edges = tracker.take(
    capRows(
      [...flow.edges].sort((a, b) => b.count - a.count),
      FLOW_EDGES,
    ),
  );
  const journey = flow.journey;
  return {
    totalTools: flow.totalTools,
    nodes: nodes.map((node) => ({
      id: node.id,
      kind: node.kind,
      label: node.label,
      invocations: node.invocations,
      impressions: node.impressions,
      tint: node.tint,
      signalIds: node.signalIds,
    })),
    edges: edges.map((edge) => ({
      from: edge.from,
      to: edge.to,
      kind: edge.kind,
      count: edge.count,
      tint: edge.tint,
    })),
    journeys: journey
      ? {
          turns: journey.turns,
          paths: tracker
            .take(
              capRows(
                [...journey.paths].sort((a, b) => b.turns - a.turns),
                FLOW_PATHS,
              ),
            )
            .map((path) => ({
              start: path.start,
              tools: path.tools,
              end: path.end,
              turns: path.turns,
            })),
        }
      : null,
  };
}

/** The failed and the slow steps, as the page names them; null when the reading stored no steps. */
function stepsData(projectId: string, found: NoToolCalls) {
  const reading = stepReading(projectId, found);
  if (!reading) return null;
  const rows = (steps: readonly RunStepView[]) =>
    steps.map((step) => ({ ...step, failureShare: round(step.failureShare) }));
  return { ...reading, failed: rows(reading.failed), slow: rows(reading.slow) };
}

function importView(item: ImportSummary, tracker: TruncationTracker) {
  return {
    id: item.id,
    source: item.source,
    status: item.status,
    label: item.label,
    windowDays: item.windowDays,
    runsImported: item.runsImported,
    truncated: item.truncated,
    failure: item.failure,
    failureDetail: item.failureDetail ? tracker.text(item.failureDetail, 300) : null,
    startedAt: item.startedAt,
    finishedAt: item.finishedAt,
  };
}

/** The page's state with its words, and the next move for an agent. */
function stateView(
  state: HealthPageState | null,
  windowDays: WindowDays,
  now: Date,
  plans: boolean,
  sourceLabel: Readonly<Record<string, string>>,
  runSpans: boolean,
) {
  if (!state) return { kind: "collecting", title: "", body: "" };
  const copy = healthStateCopy(state, {
    windowDays,
    now,
    canImport: false,
    plans,
    sourceLabel,
    runSpans,
  });
  return { ...state, title: copy.title, body: copy.body };
}

/** What MCP returns of the profile (ADR-0020): the content the traces hold, no kind. */
export function profileView(profile: ReadProfile) {
  return { content: profile.content };
}

function healthHint(
  model: HealthPageModel,
  state: HealthPageState | null,
  openIssues: number,
): string {
  const next = nextHint(model, state, openIssues);
  return model.coverage?.low
    ? `The score, tiles and issues read ${coverageRuns(model.coverage)}: do not report them for all runs. ${next}`
    : next;
}

function nextHint(
  model: HealthPageModel,
  state: HealthPageState | null,
  openIssues: number,
): string {
  if (
    state?.kind === "building" &&
    !state.working &&
    (state.phase === "computing" || state.phase === "stalled")
  ) {
    return "Runs no reading has read yet are waiting. Call request_analysis with what: health to start one, then get_analysis_freshness with section health.";
  }
  if (!isHealthUnlocked(model))
    return "Too early to call: a reading needs more turns. Check get_analysis_freshness, or try a wider windowDays.";
  return openIssues > 0
    ? "list_issue_examples with issue ids shows the turns behind an issue; list_insights and get_fix turn an issue into a change. get_self_corrections reads the agent's self-corrections."
    : "No open issues in this window. get_self_corrections reads the agent's self-corrections.";
}

function storyStep(
  step: EvidenceTurn["steps"][number],
  tracker: TruncationTracker,
  content: boolean,
) {
  if (step.kind === "search") {
    const query =
      content && step.query.state === "captured"
        ? tracker.text(step.query.text, QUERY_CHARS)
        : null;
    return {
      kind: "search" as const,
      query,
      queryState: step.query.state,
      listed: step.listed,
      flag: step.flag?.label ?? null,
    };
  }
  return {
    kind: "invoke" as const,
    toolId: step.toolId,
    pickedRank: step.pickedRank,
    outcome: step.outcome,
    tookMs: step.tookMs,
    flag: step.flag?.label ?? null,
  };
}

function exampleTurn(
  projectId: string,
  turn: EvidenceTurn,
  tracker: TruncationTracker,
  content: boolean,
) {
  return {
    turnId: turn.turnId,
    traceId: turn.traceId,
    startedAt: turn.startedAt,
    turnSource: turn.turnSource,
    steps: tracker
      .take(capRows(turn.steps, STEPS_PER_TURN))
      .map((step) => storyStep(step, tracker, content)),
    href: turnTracesHref(projectId, turn.turnId),
  };
}

/** An example's one sentence without the agent's words: the default sentence quotes its phrase. */
function exampleSummary(
  example: SelfCorrectionsPageModel["examples"][number],
  content: boolean,
): string {
  if (content || !example.phrase || !example.summary.includes(example.phrase))
    return example.summary;
  return "The agent corrected itself.";
}

function selfCorrectionsView(
  page: SelfCorrectionsPageModel,
  card: SelfCorrectionsCardModel,
  limit: number,
  tracker: TruncationTracker,
  content: boolean,
) {
  const rows = <T>(items: readonly T[]) =>
    tracker.take(capRows(items, Math.min(limit, SECTION_ROWS)));
  return {
    state: page.state,
    windowDays: page.windowDays,
    computedAt: page.computedAt,
    filters: page.filters.map((filter) => ({
      field: filter.field,
      label: filter.label,
      value: filter.value,
    })),
    turns: page.turns,
    events: page.events,
    headline: {
      rate: card.rate,
      recovered: card.recovered,
      recoveredShare: round(card.recoveredShare),
      topTool: card.topTool
        ? {
            id: card.topTool.entryId,
            name: card.topTool.name,
            events: card.topTool.events,
            mainKind: card.topTool.mainKind,
          }
        : null,
      topPhrase:
        content && card.phrasesCaptured && card.topPhrase
          ? {
              phrase: tracker.text(card.topPhrase.phrase, PHRASE_CHARS),
              events: card.topPhrase.events,
            }
          : null,
    },
    stats: page.stats,
    trend: page.trend ? { values: page.trend.values, bucketDays: page.trend.bucketDays } : null,
    byKind: page.byKind.map((row) => ({
      kind: row.kind,
      label: row.label,
      events: row.events,
      share: round(row.share),
      measured: row.measured,
    })),
    byTool: rows(page.byTool).map((row) => ({
      id: row.entryId,
      kind: row.entryKind,
      name: row.name,
      events: row.events,
      share: round(row.share),
      mainKind: row.mainKind,
      task: row.task ? { id: row.task.id, name: row.task.name } : null,
    })),
    withoutTool: page.withoutTool,
    byTask: rows(page.byTask).map((row) => ({
      id: row.id,
      name: row.name,
      events: row.events,
      turns: row.turns,
      per100: round(row.per100, 1),
      share: round(row.share),
    })),
    unplaced: page.unplaced,
    byIntent: page.byTopic
      ? rows(page.byTopic).map((row) => ({
          id: row.id,
          name: row.name,
          events: row.events,
          turns: row.turns,
          per100: round(row.per100, 1),
          share: round(row.share),
        }))
      : null,
    // The agent's own phrases, shown on the page only when its replies were captured.
    phrases:
      content && page.phrases.captured
        ? rows(page.phrases.top).map((row) => ({
            phrase: tracker.text(row.phrase, PHRASE_CHARS),
            kind: row.kindLabel,
            events: row.events,
            share: round(row.share),
          }))
        : null,
    examples: rows(page.examples).map((example) => ({
      id: example.id,
      kind: example.kindLabel,
      phrase: content && example.phrase ? tracker.text(example.phrase, PHRASE_CHARS) : null,
      summary: exampleSummary(example, content),
      context: example.context,
      occurredAt: example.occurredAt,
      href: example.traceHref,
    })),
    fixes: page.fixes.map((fix) => ({
      issueId: fix.id,
      fix: tracker.text(fix.fix, 400),
      why: tracker.text(fix.why, 400),
      reason: fix.reason,
      pattern: fix.pattern,
      subject: { kind: fix.subject.kind, id: fix.subject.id, name: fix.subject.name },
      descriptionTool: fix.descriptionTool,
      href: fix.issueHref,
    })),
  };
}

export function healthOperations(deps: HealthOperationDeps = defaultHealthDeps): McpOperation[] {
  return [
    defineOperation({
      id: "get_agent_health",
      domain: "observability",
      title: "Get agent health",
      description:
        "Read Agent health over 7, 30 or 90 days. It returns the tiles, turn shapes, flow map, setup, page state, issues, imports, and coverage (runs read of runs held). When no run calls a tool, steps can replace shapes. The plan limits the open issues. The Aborted shape counts runs whose last model call was cut off. The Completed tile does not count them. Call list_issue_examples for an issue's turns.",
      keywords: [
        "health summary",
        "turn shapes",
        "aborted runs",
        "flow map",
        "capture level",
        "too early to call",
        "health imports",
      ],
      scope: "project",
      mutates: false,
      contentAccess: "required",
      params: z.object({
        ...projectScoped,
        windowDays: windowDaysParam,
        since: windowParams.since.describe(
          "ISO-8601 start of the window the issues, tiles and score read. Defaults to windowDays before until. Read only when the result has a window: then each figure gives its window, turnsScanned and computedAt. importIssues lists a failed or stopped import with the days the reading is missing.",
        ),
        until: windowParams.until,
        limit: limitParam,
        ...sourceParams,
      }),
      async execute(ctx, params) {
        const organization = await requireAgentHealth(deps, ctx.projectId);
        const source = sourceOf(params);
        const limits = getAgentHealthLimits(organization);
        const windowDays = parseWindowDays(String(params.windowDays), limits.agentHealthWindowDays);
        // RP-1800: every figure names what it stands on, and a failed or held import is an issue.
        // Never wider than the plan's longest window.
        const range =
          params.since || params.until
            ? resolveWindow(
                params,
                { defaultDays: windowDays, maxDays: limits.agentHealthWindowDays },
                deps.now(),
              )
            : null;
        const tracker = new TruncationTracker();
        // As the page: what content the traces hold (ADR-0020) decides its setup facts; null when unreadable.
        const profile = (await deps.loadProfile?.(ctx.projectId, organization.id)) ?? null;
        const [loaded, imports, sourceLabel] = await Promise.all([
          deps.loadHealthModel(
            ctx.projectId,
            windowDays,
            limits,
            profile,
            range ? { since: range.since, until: range.until } : undefined,
            source,
          ),
          deps.listImports(ctx.projectId),
          deps.importSourceLabels?.() ?? {},
        ]);
        const model = applyPlanLimits(loaded ?? pendingHealthModel(windowDays), limits);
        // Read only: the page asks for a reading on view; an MCP read never does (request_analysis does).
        const state = await deps.loadPageState({
          projectId: ctx.projectId,
          organizationId: organization.id,
          model,
          modelUnavailable: loaded === null,
          imports,
          planWindowDays: limits.agentHealthWindowDays,
          readOnly: true,
          ...(source ? { source } : {}),
        });
        const openIssues = model.signals.length + model.lockedCount;
        // The Health score and the page's rows go to the view alone, and only where the page shows a reading.
        const pageState = summaryState(state, model);
        const view = ctx.forView
          ? healthScoreViewData(
              ctx.projectId,
              model,
              pageState.kind === "ready"
                ? null
                : stateView(
                    pageState,
                    windowDays,
                    deps.now(),
                    billingSelfServe(organization),
                    sourceLabel,
                    model.runSpans === true,
                  ),
            )
          : null;
        const issues = tracker.take(capRows(model.signals, params.limit));
        // Every figure names what it stands on (RP-1800).
        const basis = model.figureBasis ?? null;
        const importOpen = importIssues(imports, sourceLabel);
        const withBasis = <T extends object>(row: T) => (basis ? { ...row, basis } : row);
        return {
          ...(view ? { view } : {}),
          data: {
            windowDays,
            ...(source ? { source } : {}),
            ...(windowDays !== params.windowDays ? { requestedWindowDays: params.windowDays } : {}),
            windowOptions: windowOptionsForPlan(limits.agentHealthWindowDays)
              .filter((option) => !option.locked)
              .map((option) => option.days),
            readiness: healthReadiness(model),
            state: stateView(
              state,
              windowDays,
              deps.now(),
              billingSelfServe(organization),
              sourceLabel,
              model.runSpans === true,
            ),
            turns: model.turns,
            floor: model.floor,
            computedAt: model.computedAt,
            ...(model.coverage ? { coverage: model.coverage } : {}),
            signalWindowDays: model.signalWindowDays,
            ...(basis
              ? {
                  window: basis.window,
                  turnsScanned: basis.turnsScanned,
                  ...(range?.clamped ? { windowClamped: true } : {}),
                }
              : {}),
            sourceMode: model.sourceMode,
            turnSourceMix: model.turnSourceMix,
            captureLevel: model.captureLevel,
            captureUnlocks: model.captureUnlocks.map((unlock) => ({
              label: unlock.label,
              description: unlock.description,
            })),
            setup: model.setup ?? null,
            ...(profile ? { profile: profileView(profile) } : {}),
            tiles: model.tiles.map((tile) => withBasis(tileView(tile))),
            shapes: model.shapes.map((shape) => ({
              shape: shape.shape,
              label: shape.label,
              description: shape.description,
              share: round(shape.share),
              count: shape.count,
            })),
            flow: flowView(model.flow, tracker),
            // No run calls a tool, so the page shows these steps instead.
            ...(model.noToolCalls ? { steps: stepsData(ctx.projectId, model.noToolCalls) } : {}),
            tasks: model.workflows
              ? tracker.take(capRows(model.workflows.items, SECTION_ROWS)).map((row) =>
                  withBasis({
                    id: row.id,
                    name: row.name,
                    runs: row.runs,
                    share: round(row.share),
                    completion: round(row.completion),
                    medianMs: row.medianMs,
                  }),
                )
              : null,
            openIssueCount: openIssues,
            issues: issues.map((signal) => withBasis(signalRow(ctx.projectId, signal, tracker))),
            lockedIssueCount: model.lockedCount,
            tooEarly: model.tooEarly.map((signal) => signalRow(ctx.projectId, signal, tracker)),
            hiddenIssues: (model.dismissed ?? []).map((hidden) => ({
              id: hidden.id,
              kind: hidden.kind,
              toolId: hidden.toolId,
              label: hidden.label,
            })),
            exampleTurnsPerIssue: model.evidenceTurnsPerSignal,
            imports: imports ? imports.map((item) => importView(item, tracker)) : null,
            // A failed or held import: the reading is missing those days (RP-1802). Null when the
            // imports could not be read.
            importIssues: imports ? importOpen : null,
            href: agentHealthHref(ctx.projectId, windowDays),
          },
          truncated: tracker.value,
          hint: [
            ...(profile ? [askCopy(profile)?.detail ?? null] : []),
            healthHint(model, state, openIssues),
            ...importOpen.map((issue) => issue.claim),
          ]
            .filter(Boolean)
            .join(" "),
        };
      },
    }),
    defineOperation({
      id: "list_issue_examples",
      domain: "observability",
      title: "List issue examples",
      description:
        "Example turns behind one or more Agent health issues, newest first: each step of the turn (search, tool call, outcome, rank) with the step the issue is about flagged. Turns per issue follow the plan; none on a plan without examples. Issue ids come from get_agent_health.",
      keywords: ["issue examples", "example turns", "evidence turns"],
      scope: "project",
      mutates: false,
      contentAccess: "checked",
      params: z.object({
        ...projectScoped,
        issueIds: z
          .array(uuidParam())
          .min(1)
          .max(MAX_ISSUES_PER_REQUEST)
          .describe("Issue ids from get_agent_health or list_insights."),
      }),
      async execute(ctx, params) {
        const organization = await requireAgentHealth(deps, ctx.projectId);
        const limits = getAgentHealthLimits(organization);
        const exampleLimits: ExampleLimits = {
          perIssue: turnsPerIssue(limits.agentHealthEvidenceTurns),
          shown: limits.agentHealthSignalsShown,
        };
        // The plan shows no example turns: say so without reading any, as the console does.
        if (exampleLimits.perIssue <= 0) {
          return {
            data: { locked: true, examples: [] },
            hint: "This plan shows no example turns. A paid plan shows them.",
          };
        }
        const ids = [...new Set(params.issueIds)];
        const tracker = new TruncationTracker();
        const [examples, content] = await Promise.all([
          deps.readIssueExamples(ctx.projectId, ids, exampleLimits),
          mayReadContent(ctx, deps),
        ]);
        return {
          data: {
            locked: false,
            turnsPerIssue: exampleLimits.perIssue,
            examples: examples.map((issue) => ({
              id: issue.id,
              total: issue.total,
              turns: issue.turns.map((turn) => exampleTurn(ctx.projectId, turn, tracker, content)),
            })),
            ...withheldMarker(content),
          },
          truncated: tracker.value,
          hint: contentHint(
            content,
            examples.length < ids.length
              ? "An id with no examples is not an open issue of this project, or is past the plan's issue limit."
              : "get_trace with a traceId opens a turn's full trace.",
          ),
        };
      },
    }),
    defineOperation({
      id: "set_health_signal_hidden",
      domain: "writes",
      title: "Hide or show a slow tool issue",
      description:
        "Hide an open slow tool issue (latency_outlier or wait_heavy) as slow by design, or show a hidden one again. Changes what the team's Agent health page lists, not what is measured. Hidden issues appear in get_agent_health as hiddenIssues.",
      keywords: ["slow by design", "hide issue", "dismiss issue", "show again"],
      scope: "project",
      mutates: true,
      contentAccess: "none",
      params: z.object({
        ...projectScoped,
        signalId: uuidParam().describe(
          "The issue id from get_agent_health (issues or hiddenIssues).",
        ),
        hidden: z
          .boolean()
          .describe("true hides the issue as slow by design; false shows it again."),
      }),
      async execute(ctx, params) {
        await requireAgentHealth(deps, ctx.projectId);
        const changed = await deps.setSignalDismissed({
          projectId: ctx.projectId,
          signalId: params.signalId,
          kinds: DISMISSABLE_KINDS,
          dismissed: params.hidden,
          by: mcpActor(ctx.auth, ctx.projectId),
        });
        if (!changed) {
          throw new McpOperationError(
            "not_found",
            params.hidden
              ? "No open slow tool issue with that id. Only latency_outlier and wait_heavy issues can be hidden."
              : "No hidden issue with that id.",
            { reason: "not_hideable" },
          );
        }
        const event = params.hidden ? "health_signal_dismissed" : "health_signal_restored";
        await deps.trackServerEvent(event, mcpEventContext(ctx), {
          object_action: event,
          kind: changed.kind,
          ...(params.hidden ? { reason: "slow_by_design" } : {}),
          surface: "mcp",
        });
        return {
          data: { id: changed.id, kind: changed.kind, hidden: params.hidden },
          hint: params.hidden
            ? "Hidden. Call set_health_signal_hidden with hidden: false to show it again."
            : "Shown again: it is back in get_agent_health's issues.",
        };
      },
    }),
    defineOperation({
      id: "request_analysis",
      domain: "writes",
      title: "Request a fresh reading",
      description:
        "Ask for a fresh reading of Agent health (what: health) or of Intents (what: intents), each with a 10 minute cooldown. Returns the job id to poll with get_job_status, or the cooldown. Then get_analysis_freshness.",
      keywords: ["read now", "recompute", "refresh reading", "rerun analysis"],
      scope: "project",
      mutates: true,
      contentAccess: "none",
      params: z.object({
        ...projectScoped,
        what: z
          .enum(["health", "intents"])
          .describe("health: the Agent health reading. intents: the Intents reading."),
      }),
      async execute(ctx, params) {
        if (params.what === "intents") {
          await requireOrganization(deps, ctx.projectId);
          // Each reading names intents with a model on Ratel's account: one per 10 minutes, whoever asked.
          const at = deps.now();
          const last = await deps.lastTopicReadingActivity(
            ctx.projectId,
            new Date(at.getTime() - TOPIC_READING_COOLDOWN_MS),
          );
          if (last) {
            const waitMs = last.getTime() + TOPIC_READING_COOLDOWN_MS - at.getTime();
            return {
              data: {
                what: "intents",
                queued: false,
                reason: "cooldown",
                retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)),
              },
              hint: "An intents reading was queued or finished in the last 10 minutes. get_analysis_freshness with section intents shows whether it is running; list_intents reads the latest.",
            };
          }
          const queued = await deps.enqueueAssignTopicsJob(ctx.projectId);
          deps.scheduleProjectDrain(ctx.projectId);
          await deps.trackServerEvent("topic_run_requested", mcpEventContext(ctx), {
            object_action: "topic_run_requested",
            coalesced: queued === null,
            surface: "mcp",
          });
          return {
            data: {
              what: "intents",
              queued: true,
              jobId: queued?.id ?? null,
              coalesced: queued === null,
            },
            hint: queued
              ? "Poll get_job_status with this jobId; once it completes, list_intents reads the new reading."
              : "A reading was already waiting, so none was added. get_job_status without a jobId lists it.",
          };
        }

        const organization = await requireAgentHealth(deps, ctx.projectId);
        let attempted = false;
        let failed = false;
        let build: { id: string } | null = null;
        const requested = await deps.requestHealthReading(
          { projectId: ctx.projectId, organizationId: organization.id, reason: "mcp_request" },
          {
            enqueueBuild: async (projectId, reading) => {
              attempted = true;
              try {
                build = await deps.enqueueBuild(projectId, reading);
                return build;
              } catch (err) {
                failed = true;
                throw err;
              }
            },
            // The reading request's own event, said as the MCP caller rather than the page.
            trackServerEvent: (event, _context, properties) =>
              deps.trackServerEvent(event, mcpEventContext(ctx), {
                ...properties,
                source: "mcp",
                surface: "mcp",
              }),
          },
        );
        if (!attempted) {
          return {
            data: {
              what: "health",
              queued: false,
              reason: "cooldown",
              retryAfterSeconds: READING_REQUEST_COOLDOWN_MS / 1000,
            },
            hint: "A reading was asked for in the last 10 minutes. get_analysis_freshness with section health shows whether it is running.",
          };
        }
        if (!requested || failed) {
          logger.error({ project_id: ctx.projectId }, "mcp health reading request failed");
          throw new McpOperationError(
            "internal",
            "The reading could not be queued. Try again in a few minutes.",
          );
        }
        const jobId = (build as { id: string } | null)?.id ?? null;
        return {
          data: { what: "health", queued: true, jobId, coalesced: jobId === null },
          hint: jobId
            ? "This queues a turn build that then starts the reading. Poll get_job_status with this jobId, then get_analysis_freshness with section health, then get_agent_health."
            : "A build was already queued; the reading rides on it. get_analysis_freshness with section health shows its progress.",
        };
      },
    }),
    defineOperation({
      id: "get_self_corrections",
      domain: "observability",
      title: "Get self-corrections",
      description:
        "The Self-corrections page: how often the agent goes back on itself per 100 turns against the window before, by kind, after which tool, by task and by intent, top phrases (when replies are captured), recent examples and the fixes of open issues. Filter by tool, task or intent.",
      keywords: [
        "self-corrections",
        "self corrections",
        "retried",
        "apologized",
        "went back on itself",
      ],
      scope: "project",
      mutates: false,
      contentAccess: "required",
      params: z.object({
        ...projectScoped,
        windowDays: windowDaysParam,
        tool: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe("Only after this tool: a catalog id, or skill:<id>."),
        task: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe("Only in this task id (get_agent_health tasks)."),
        intent: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe("Only in this intent id (list_intents)."),
        limit: limitParam,
      }),
      async execute(ctx, params) {
        const organization = await requireOrganization(deps, ctx.projectId);
        const limits = getAgentHealthLimits(organization);
        const windowDays = parseWindowDays(String(params.windowDays), limits.agentHealthWindowDays);
        const filters = {
          tool: params.tool ?? null,
          task: params.task ?? null,
          topic: params.intent ?? null,
        };
        const tracker = new TruncationTracker();
        const profile = (await deps.loadProfile?.(ctx.projectId, organization.id)) ?? null;
        const [page, card, content] = await Promise.all([
          deps.loadSelfCorrectionsPage({
            projectId: ctx.projectId,
            windowDays,
            filters,
            ...(profile ? { profile } : {}),
          }),
          deps.loadSelfCorrectionsCard(ctx.projectId, windowDays, profile),
          mayReadContent(ctx, deps),
        ]);
        return {
          data: {
            ...selfCorrectionsView(page, card, params.limit, tracker, content),
            ...(profile ? { profile: profileView(profile) } : {}),
            ...(windowDays !== params.windowDays ? { requestedWindowDays: params.windowDays } : {}),
            href: selfCorrectionsHref(ctx.projectId, { days: windowDays, filters }),
            ...withheldMarker(content),
          },
          truncated: tracker.value,
          hint: contentHint(
            content,
            page.state === "not_read"
              ? "No reading has written self-corrections yet. request_analysis with what: health starts one."
              : "get_fix with a fix's issueId as insightId returns the change; get_session replays a session step by step.",
          ),
        };
      },
    }),
    defineOperation({
      id: "get_session_issues",
      domain: "observability",
      title: "Get session issues",
      description:
        "What goes wrong inside sessions, found by rules (errors, repeated work, slow or oversized calls, runs with no answer), by group: sessions hit, share of wasted calls, evidence, tier, cause, what was ruled out. missingAbilities: what people ask for with no tool for it. taskImpact: the tasks an issue failed or slowed down, its share and what a fix gains at most. No model is called. Filter by group.",
      keywords: [
        "session issues",
        "errors in sessions",
        "repeated calls",
        "retries",
        "wasted calls",
        "what goes wrong",
      ],
      scope: "project",
      mutates: false,
      contentAccess: "checked",
      params: z.object({
        ...projectScoped,
        windowDays: windowDaysParam,
        group: z
          .enum(PROBLEM_GROUPS)
          .optional()
          .describe("Only the issues of this group (the result's groups)."),
        limit: limitParam,
        includeArchived: z
          .boolean()
          .default(false)
          .describe(
            "Also list the archived issues (sessionIssues), apart from the list. They are left out of it either way.",
          ),
      }),
      async execute(ctx, params) {
        const organization = await requireSessionIssues(deps, ctx.projectId);
        // Off, nothing of archiving is read and the answer is as before.
        const archive = (await deps.issueArchiveEnabled?.(organization)) ?? false;
        if (params.includeArchived && !archive)
          throw new McpOperationError(
            "forbidden",
            "Archiving is not on for this project (sessionIssues).",
            {
              reason: "issue_archive_off",
            },
          );
        const limits = getAgentHealthLimits(organization);
        const windowDays = parseWindowDays(String(params.windowDays), limits.agentHealthWindowDays);
        const query = { ...DEFAULT_PROBLEMS_QUERY, days: windowDays, group: params.group ?? null };
        const skipWaits = (await deps.sessionIssueWaitsEnabled?.(organization)) ?? false;
        const coverage = (await deps.sessionIssueCoverageEnabled?.(organization)) ?? false;
        // Off, no finding is read and the answer carries nothing a model wrote.
        const findings = (await deps.sessionIssueJudgeEnabled?.(organization)) ?? false;
        // Off, nothing the Project Agent found or checked is read.
        const agentWork = (await deps.sessionIssueAgentEnabled?.(organization)) ?? false;
        // Off, no question a model read over the runs is read.
        const reads = (await deps.sessionIssueReadsEnabled?.(organization)) ?? false;
        // On, the Session issues list is gone: the answer links to Agent health, which lists them.
        const oneList = (await deps.healthOneIssueListEnabled?.(organization)) ?? false;
        const now = deps.now();
        // Agent health's list is of every group and leaves the judge's findings out: only such a
        // read is matched to the tasks. With either, the list is read again as Agent health reads it.
        const whereabouts =
          !findings &&
          query.group === null &&
          ((await deps.taskIssuesEnabled?.(organization)) ?? false);
        const [page, content] = await Promise.all([
          deps.loadSessionIssues({
            projectId: ctx.projectId,
            query,
            now,
            ...(whereabouts ? { whereabouts } : {}),
            ...(skipWaits ? { skipWaits } : {}),
            ...(coverage ? { coverage } : {}),
            ...(archive ? { archive } : {}),
            ...(findings ? { findings } : {}),
            ...(agentWork ? { agentWork } : {}),
            ...(reads ? { reads } : {}),
          }),
          mayReadContent(ctx, deps),
        ]);
        const taskIssues = await taskIssuesOf(deps, {
          projectId: ctx.projectId,
          organization,
          windowDays,
          mayRead: content,
          withExamples: true,
          now,
          ...(whereabouts && page.state === "ready" ? { page } : {}),
        });
        const archivedHealth =
          params.includeArchived && deps.loadArchivedHealthIssues
            ? await deps.loadArchivedHealthIssues(ctx.projectId)
            : [];
        const tracker = new TruncationTracker();
        const rows = tracker.take(capRows(page.list.rows, params.limit));
        // Errors the list leaves out, named by Root cause analysis for the tasks they hurt.
        const listedIds = new Set(page.list.rows.map(({ id }) => id));
        const provenByTasks = (taskIssues?.issues ?? []).filter(({ id }) => !listedIds.has(id));
        return {
          data: {
            state: page.state,
            windowDays,
            ...(windowDays !== params.windowDays ? { requestedWindowDays: params.windowDays } : {}),
            issueCount: page.list.rows.length,
            totals: {
              sessions: page.totals.sessions,
              sessionsWithIssues: page.totals.sessionsWithProblems,
              calls: page.totals.calls,
              errors: page.totals.errors,
            },
            groups: page.groups.map(({ group, count }) => ({
              group,
              label: PROBLEM_GROUP_LABELS[group],
              count,
            })),
            issues: rows.map((issue) => ({
              ...sessionIssueView(issue, content, ctx.projectId),
              ...issueTasksView(taskIssues, issue.id),
            })),
            ...(taskIssues ? { tasks: taskTotalsView(taskIssues) } : {}),
            ...(provenByTasks.length > 0
              ? {
                  errorsBehindTasks: provenByTasks.map((issue) => ({
                    ...sessionIssueView(issue, content, ctx.projectId),
                    ...issueTasksView(taskIssues, issue.id),
                  })),
                }
              : {}),
            ...(page.found
              ? {
                  foundByAgent: page.found.map((row) =>
                    foundIssueView(row, content, ctx.projectId),
                  ),
                }
              : {}),
            ...(page.reads ? { readByModel: page.reads.map(readIssueView) } : {}),
            ...(taskIssues && taskIssues.abilities.tasks > 0
              ? { missingAbilities: missingAbilitiesData(taskIssues, ctx.auth.kind === "api-key") }
              : {}),
            // What the telemetry lacks for a rule to judge it, and what was left out for want of evidence.
            gaps: page.gaps.map(({ key, missing, send }) => ({ key, missing, send })),
            withheld: page.withheld,
            minor: page.minor,
            ...(page.capped
              ? {
                  readSince: new Date(page.capped.since).toISOString(),
                  rowLimit: page.capped.rowLimit,
                }
              : {}),
            href: oneList
              ? agentHealthHref(ctx.projectId, windowDays)
              : problemsHref(ctx.projectId, query),
            ...(archive ? { archivedCount: page.archived?.length ?? 0 } : {}),
            ...(params.includeArchived
              ? {
                  archived: {
                    issues: (page.archived ?? []).map((issue) => ({
                      ...sessionIssueView(issue, content, ctx.projectId),
                      archivedAt: issue.archivedAt,
                    })),
                    ...(page.archivedReads
                      ? {
                          readByModel: page.archivedReads.map((row) => ({
                            ...readIssueView(row),
                            archivedAt: row.archivedAt,
                          })),
                        }
                      : {}),
                    healthIssues: archivedHealth.map(({ id, title, subject, archivedAt }) => ({
                      id,
                      title,
                      subject,
                      archivedAt,
                    })),
                  },
                }
              : {}),
            ...withheldMarker(content),
          },
          truncated: tracker.value || page.capped !== null,
          hint: contentHint(
            content,
            page.state === "empty"
              ? "No session in this window. A longer windowDays reads further back."
              : "get_session replays one session step by step; get_agent_health reads the issues found across turns.",
          ),
        };
      },
    }),
  ];
}
