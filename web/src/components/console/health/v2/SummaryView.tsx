import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { PEEK_PARAM } from "@ratel/design-system/peek";
import { Callout } from "@ratel/design-system/states";
import type { ComponentType, ReactNode } from "react";
import { AnalysisStatus } from "@/components/console/freshness/AnalysisStatus";
import { TaskDetails } from "@/components/console/health/focused/TaskDetails";
import { RefreshWhileBuilding } from "@/components/console/health/RefreshWhileBuilding";
import { setupCardModel } from "@/components/console/health/setup-card-model";
import { HealthStateV2 } from "@/components/console/health/v2/HealthStateV2";
import { ImportIssuesCallout } from "@/components/console/health/v2/ImportIssuesCallout";
import { InferredToolsCallout } from "@/components/console/health/v2/InferredToolsCallout";
import { OpenImportButtonV2 } from "@/components/console/health/v2/OpenImportButtonV2";
import { PartialReading } from "@/components/console/health/v2/PartialReading";
import { ProfileNote } from "@/components/console/health/v2/ProfileNote";
import { SetupCallout } from "@/components/console/health/v2/SetupCallout";
import { SetupGuidePanel } from "@/components/console/health/v2/SetupGuidePanel";
import { SummaryMenu } from "@/components/console/health/v2/SummaryMenu";
import {
  type CaptureNudgeInput,
  nudgeShown,
  pageUnlocks,
} from "@/components/console/health/v2/setup-nudge";
import {
  fixLookups,
  SUMMARY_HEADER_TYPE,
  SUMMARY_TITLE,
  summaryDescription,
  taskLookups,
} from "@/components/console/health/v2/summary-model";
import { ToolSpansBlock } from "@/components/console/health/v2/ToolSpansBlock";
import { WindowSwitch } from "@/components/console/health/v2/WindowSwitch";
import { RootCausesPanelOf } from "@/components/console/sentiment/RootCauses";
import { RootCausesHost } from "@/components/console/sentiment/RootCausesHost";
import type { PanelTurn } from "@/components/console/turn-panel/useTurnPanel";
import type {
  HealthImporterProps,
  HealthShareLink,
  HealthShareProps,
} from "@/lib/contracts/composition";
import type { ImportSummary } from "@/lib/contracts/imported-runs";
import type { HealthScoreView } from "@/lib/readings/trace-signals/health-score";
import type { PartialReading as PartialReadingModel } from "@/lib/readings/trace-signals/partial-reading";
import {
  type HealthPageModel,
  runWindowLabel,
  type WindowOption,
  windowPhrase,
} from "@/lib/readings/trace-signals/view";
import type { FixesModel } from "@/lib/views/fixes/types";
import { pageGap, signalsForGap } from "@/lib/views/health/data-gaps-model";
import type { HallucinationRateCard } from "@/lib/views/health/hallucinations/rate-card";
import type { ImportIssue } from "@/lib/views/health/import-issues";
import { issueRows, issuesLine } from "@/lib/views/health/issue-rows";
import { lowConfidenceCopy } from "@/lib/views/health/low-confidence-copy";
import { type HealthPageState, stateReadiness, summaryState } from "@/lib/views/health/page-state";
import { earlyReadingCopy } from "@/lib/views/health/page-state-copy";
import type { TaskCompletionCard } from "@/lib/views/health/root-causes/completion-card";
import type { OneIssueListModel } from "@/lib/views/health/session-issues/one-list";
import type { SessionIssuesSummaryModel } from "@/lib/views/health/session-issues/summary-row";
import type { TaskEconomicsReport } from "@/lib/views/health/task-economics/model";
import type { TaskIssuesReport } from "@/lib/views/health/task-issues/load";
import { type ListedRows, reasonIssues } from "@/lib/views/health/task-issues/reason-issues";
import { rootCauseIssues } from "@/lib/views/health/task-issues/root-cause-issues";
import { chainFolding } from "@/lib/views/health/workflows-view";
import type { TaskListModel } from "@/lib/views/tasks/model";
import type { SentimentPageModel } from "@/lib/views/traces/sentiment/page-model";

/**
 * Agent health's page: its header (the window, the menu), the notices about the
 * data, and the reading the caller draws (`FocusedHealthView`). Before there is a
 * reading, one designed state sits where the reading would.
 *
 * Owned (ADR-0004): no public share link or plan to pick. The sections that
 * upstream hands an upgrade link get none, so nothing is sold. The importer is
 * the edition's (`EditionUi.HealthImports`), absent without one.
 */

export interface SummaryImports {
  list: readonly ImportSummary[];
  contactUrl: string | null;
  sourceLabel: Readonly<Record<string, string>>;
  Importer: ComponentType<HealthImporterProps>;
}

export interface SummaryShare {
  link: HealthShareLink | null;
  canManage: boolean;
  Dialog: ComponentType<HealthShareProps>;
}

/** Root cause analysis as the address opens it over the page, with the turn open in it. */
export interface SummaryRootCauses {
  model: SentimentPageModel;
  turn: PanelTurn | null;
}

export interface SummaryViewProps {
  projectId: string;
  projectName: string;
  /** Already cut to the limits (`applyPlanLimits`); example turns are read on demand, not carried. */
  model: HealthPageModel;
  /** What the route decided is true for this window; null when the ledger could not be read. */
  state: HealthPageState | null;
  windowOptions: readonly WindowOption[];
  /** Where a plan can be picked (billing is self-serve); null names no plan and hides the links. */
  billingHref: string | null;
  /** The plan that shows every issue and its turns ("Plus"), named by the locks; null without plans. */
  lockedPlan?: string | null;
  /** Null when the task list could not be read. */
  tasks: TaskListModel | null;
  /** Null when Fixes could not be read: no issue then claims a fix. */
  fixes: Pick<FixesModel, "open" | "applied"> | null;
  /** The printable report for this window; null hides it. */
  reportHref: string | null;
  /** Null when the importer is off (no edition importer, or its read failed). */
  imports: SummaryImports | null;
  /** RP-1802: failed or held imports as issues above the score; null or absent hides them. */
  importIssues?: readonly ImportIssue[] | null;
  /** `sentimentAnalysis`: task completion right above the issues; null hides it (off, or its read failed). */
  taskCompletion?: TaskCompletionCard | null;
  /** `sentimentAnalysis`: task economics, read on their own so the score never waits; null or absent hides the numbers. */
  taskEconomics?: Promise<TaskEconomicsReport | null> | null;
  /** `hallucinationDetection`: the hallucination rate beside task completion; null hides it. */
  hallucinationRate?: HallucinationRateCard | null;
  /** `sessionIssues`: the Session issues row under the issues; null or left out (off, or its read failed), there is none. */
  sessionIssues?: SessionIssuesSummaryModel | null;
  /** `sessionIssues`: its own issues and the session issues in one list, in place of both sections; null or left out, the two sections. */
  oneIssueList?: OneIssueListModel | null;
  /** `sessionIssues` and `sentimentAnalysis`: the issue that failed or slowed down each task, read after the list; null or absent hides it. */
  taskIssues?: Promise<TaskIssuesReport | null> | null;
  /** The turn opened in an issue's panel, read on its own; null while none is. */
  issueTurn?: Promise<PanelTurn | null> | null;
  /** Root cause analysis, opened from task completion; null while closed. */
  rootCauses?: SummaryRootCauses | null;
  /** Null when sharing is not offered (no edition dialog, or its read failed). */
  share?: SummaryShare | null;
  /**
   * What the stored spans of imported runs with no tool calls say, drawn in
   * place of the `imported_no_tools` block. Null when the read failed.
   */
  partial?: PartialReadingModel | null;
  /**
   * The reading's tool calls were inferred
   * from the shape of imported spans and no content came with them.
   */
  inferredTools?: boolean;
  /** The project has a usable API key: the states before a reading point at it (`HealthStateV2`). */
  hasApiKey?: boolean;
  now?: Date;
  /** The source picker (FCI-85), in the header; absent hides it. */
  sourcePicker?: ReactNode;
  /** The page's `?source=` value, kept by the window switch; null or absent for the whole project. */
  source?: string | null;
}

export function SummaryView({
  content,
  listedRows,
  ...props
}: SummaryViewProps & {
  /** Drawn once there is a reading. */
  content: ReactNode;
  /** The listed rows that tell a session issue, so Root cause analysis names it as the list does. */
  listedRows?: () => ListedRows;
}) {
  const page = (
    <Page>
      <PageHeader
        title={SUMMARY_TITLE}
        {...SUMMARY_HEADER_TYPE}
        description={summaryHeaderDescription(props)}
        actions={<SummaryActions {...props} />}
      />
      <PageBody>
        <SummaryBody {...props} content={content} />
      </PageBody>
    </Page>
  );
  // Task completion opens its root causes in a panel over this page.
  return props.taskCompletion ? (
    <RootCausesHost
      key={props.projectId}
      panel={<SummaryRootCausesPanel {...props} listedRows={listedRows} />}
    >
      {page}
    </RootCausesHost>
  ) : (
    page
  );
}

/** The header's sentence: the project, the window and what was read. */
export function summaryHeaderDescription({
  projectName,
  model,
  state,
}: Pick<SummaryViewProps, "projectName" | "model" | "state">): string {
  const ready = summaryState(state, model).kind === "ready";
  return summaryDescription({
    projectName,
    windowDays: model.windowDays,
    turns: model.turns,
    sourceMode: model.sourceMode,
    reading: ready && model.computedAt !== null,
  });
}

/** The header's actions: the analysis status, the source picker, the window, the menu and sharing. */
export function SummaryActions(
  props: Pick<
    SummaryViewProps,
    | "projectId"
    | "model"
    | "state"
    | "windowOptions"
    | "reportHref"
    | "imports"
    | "share"
    | "sourcePicker"
    | "source"
  >,
) {
  const { projectId, model } = props;
  const share = props.share ?? null;
  const ready = summaryState(props.state, model).kind === "ready";
  return (
    <>
      {ready ? <AnalysisStatus projectId={projectId} section="health" /> : null}
      {props.sourcePicker ?? null}
      <WindowSwitch
        projectId={projectId}
        windowDays={model.windowDays}
        options={props.windowOptions}
        source={props.source ?? null}
      />
      <SummaryMenu
        reportHref={ready ? props.reportHref : null}
        canImport={ready && props.imports !== null}
        share={share ? { linkOn: share.link !== null } : null}
      />
      {share ? (
        <share.Dialog
          projectId={projectId}
          windowDays={model.windowDays}
          initialLink={share.link}
          canManage={share.canManage}
        />
      ) : null}
    </>
  );
}

/** What the body reads before the reading: the states before one, and the importer. */
type SummaryBodyProps = Pick<
  SummaryViewProps,
  | "projectId"
  | "model"
  | "state"
  | "imports"
  | "windowOptions"
  | "billingHref"
  | "partial"
  | "hasApiKey"
>;

/**
 * The page's body: the reading the caller draws once it is ready (`content`), else the state
 * block where it would be; then the importer.
 */
export function SummaryBody({
  content,
  ...props
}: SummaryBodyProps & {
  /** Drawn once there is a reading. */
  content: ReactNode;
}) {
  const { projectId, model, imports } = props;
  const state = summaryState(props.state, model);
  const ready = state.kind === "ready";
  const canImport = imports !== null;
  const importer = (variant: "history" | "dialog") =>
    imports ? (
      <imports.Importer
        projectId={projectId}
        windowOptions={props.windowOptions}
        initialImports={imports.list}
        variant={variant}
        contactUrl={imports.contactUrl}
        readingBuilding={
          state.kind === "building" &&
          state.phase === "computing" &&
          state.working &&
          state.imported
        }
      />
    ) : null;
  return (
    <>
      <div
        className="flex flex-col gap-8"
        data-health-page-state={state.kind}
        data-health-readiness={stateReadiness(state)}
      >
        {ready ? content : <NotReady {...props} state={state} canImport={canImport} />}
      </div>
      {ready ? importer("dialog") : importer("history")}
    </>
  );
}

/**
 * Task details, opened from task completion: the panel over the page, for the page's
 * `RootCausesHost`, with the tasks' numbers, days, intents and root causes. Null `rootCauses`
 * while it is closed or read.
 */
export function SummaryRootCausesPanel({
  projectId,
  model,
  rootCauses,
  taskCompletion = null,
  taskEconomics = null,
  taskIssues = null,
  listedRows,
  now,
}: Pick<
  SummaryViewProps,
  "projectId" | "rootCauses" | "taskCompletion" | "taskEconomics" | "taskIssues" | "now"
> & {
  model: Pick<HealthPageModel, "windowDays">;
  /** The listed rows that tell a session issue, so Root cause analysis names it as the list does. */
  listedRows?: () => ListedRows | Promise<ListedRows>;
}) {
  const opened = rootCauses?.model ?? null;
  return (
    <RootCausesPanelOf
      windowDays={model.windowDays}
      model={opened}
      host={{
        path: `/project/${encodeURIComponent(projectId)}/health`,
        query: `days=${model.windowDays}`,
      }}
      otherParam={PEEK_PARAM}
      now={(now ?? new Date()).toISOString()}
      turn={rootCauses?.turn ?? null}
      issues={
        opened && taskIssues
          ? taskIssues.then((report) => report && rootCauseIssues(opened.overview.groups, report))
          : null
      }
      reasonIssues={
        opened && taskIssues
          ? taskIssues.then(
              async (report) =>
                report && reasonIssues(opened.overview.groups, report, await listedRows?.()),
            )
          : null
      }
      details={{
        title: TASK_DETAILS_TITLE,
        lead: taskCompletion ? (
          <TaskDetails projectId={projectId} card={taskCompletion} economics={taskEconomics} />
        ) : null,
      }}
    />
  );
}

/** The panel "See more details" opens. */
export const TASK_DETAILS_TITLE = "Details of tasks";

/** Before a reading: the state block where the reading would be. */
function NotReady({
  projectId,
  model,
  billingHref,
  state,
  canImport,
  imports,
  partial = null,
  hasApiKey = false,
}: SummaryBodyProps & { state: HealthPageState; canImport: boolean }) {
  if (state.kind === "ready") return null;
  if (state.kind === "tool_spans") return <ToolSpansBlock runSpans={model.runSpans} />;
  if (state.kind === "imported_no_tools" && partial)
    return (
      <PartialReading
        reading={partial}
        source={state.source}
        canImport={canImport}
        runSpans={model.runSpans}
      />
    );
  return (
    <HealthStateV2
      projectId={projectId}
      state={state}
      windowDays={model.windowDays}
      canImport={canImport}
      billingHref={billingHref}
      sourceLabel={imports?.sourceLabel}
      hasApiKey={hasApiKey}
      runSpans={model.runSpans}
    />
  );
}

/** What a ready reading's issues and score are drawn from. */
export function readyReading({
  projectId,
  model,
  tasks,
  fixes,
}: Pick<SummaryViewProps, "projectId" | "model" | "tasks" | "fixes">) {
  const gap = pageGap(model);
  const signals = signalsForGap(model.signals, gap);
  const taskSteps = taskLookups(tasks, model.workflows);
  // A gap in the data hides the run-based issues, so a score over them would claim too much.
  const score = readyScore(model);
  const rows = issueRows({
    projectId,
    signals,
    tooEarly: model.tooEarly,
    folding: chainFolding(model.workflows),
    tasks: taskSteps,
    fixes: fixLookups(fixes),
    score,
  });
  return {
    gap,
    lane: model.sourceMode === "otel" ? ("otel" as const) : ("sdk" as const),
    runLabel: runWindowLabel(model),
    score,
    rows,
    line: issuesLine(rows, signals),
  };
}

/** The reading's score: none when a gap in the data hides the run-based issues. */
export function readyScore(model: HealthPageModel): HealthScoreView | null {
  return pageGap(model) ? null : (model.score ?? null);
}

/** What a reader must know before the score: inferred tool calls, a first look. */
export function LeadingCallouts({
  state,
  model,
  imports,
  inferredTools = false,
  importIssues = null,
}: Pick<SummaryViewProps, "state" | "model" | "imports" | "inferredTools" | "importIssues">) {
  return (
    <>
      {state?.kind === "ready" && state.updating ? <RefreshWhileBuilding /> : null}
      {/* RP-1802: a failed or stopped import, the reading is missing its days (RP-1802). */}
      {importIssues ? (
        <ImportIssuesCallout
          issues={importIssues}
          action={imports ? <OpenImportButtonV2 /> : null}
        />
      ) : null}
      {inferredTools ? <InferredToolsCallout /> : null}
      {model.lowConfidence ? (
        <div data-health-low-confidence={model.lowConfidence.turns}>
          <Callout
            tone="warning"
            title={lowConfidenceCopy(model.lowConfidence)}
            action={imports ? <OpenImportButtonV2 /> : null}
          >
            The score and the issues below are a first look. Import past runs to read more now.
          </Callout>
        </div>
      ) : null}
    </>
  );
}

/** Under the score: an early reading's note when no score says it, and what to set up to read more. */
export function TrailingCallouts({
  projectId,
  state,
  model,
  imports,
  score,
}: Pick<SummaryViewProps, "projectId" | "state" | "model" | "imports"> & {
  score: HealthScoreView | null;
}) {
  const card = setupCardModel(model.setup);
  const nudge: CaptureNudgeInput | null = model.setup
    ? null
    : {
        unlocks: pageUnlocks(model.captureUnlocks),
        captureLevel: model.captureLevel,
        mode: model.sourceMode,
      };
  return (
    <>
      <ProfileNote projectId={projectId} profile={model.profile} />
      {/* With the score leading, its ring and the issues say "still calculating" without a paragraph. */}
      {model.earlyReading && !score ? (
        <EarlyReadingNotice
          signalWindowDays={model.signalWindowDays}
          importing={(imports?.list ?? []).some((item) => item.status === "running")}
          updating={state?.kind === "ready" && !!state.updating}
        />
      ) : null}
      {card || nudgeShown(nudge) ? (
        <SetupCallout projectId={projectId} card={card} nudge={nudge} />
      ) : null}
      <SetupGuidePanel
        projectId={projectId}
        card={card}
        nudge={nudge}
        captureLevel={model.captureLevel}
      />
    </>
  );
}

/**
 * An early reading's note (RC-224): this is a first look, still being
 * processed, and what the page shows will grow and may change.
 */
function EarlyReadingNotice(props: {
  signalWindowDays: number | null;
  importing: boolean;
  updating: boolean;
}) {
  const copy = earlyReadingCopy(props);
  return (
    <div data-health-early-reading={props.updating ? "updating" : "waiting"}>
      <Callout title={copy.title}>{copy.body}</Callout>
    </div>
  );
}

/** The page when no database is connected: the header and one notice. */
export function SummaryNoDatabase() {
  return (
    <Page>
      <PageHeader title={SUMMARY_TITLE} {...SUMMARY_HEADER_TYPE} />
      <PageBody>
        <Callout title="No database connected yet">
          Agent health becomes available once setup finishes.
        </Callout>
      </PageBody>
    </Page>
  );
}
