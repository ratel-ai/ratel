import { Page, PageBody } from "@ratel/design-system/page-header";
import { TextPlaceholder } from "@ratel/design-system/states";
import { type ReactNode, Suspense } from "react";
import {
  listedRows,
  ReadingGap,
  ReadingIssues,
  ReadingParts,
  ScoreCard,
  TasksCard,
  taskStrip,
} from "@/components/console/health/focused/FocusedHealthView";
import { SessionIssuesSummary } from "@/components/console/health/v2/SessionIssuesSummary";
import {
  IssuesSkeleton,
  ScoreCardSkeleton,
  SummaryActionsSkeleton,
  SummarySkeleton,
  TaskStripSkeleton,
} from "@/components/console/health/v2/SummarySkeleton";
import {
  readyScore,
  SummaryActions,
  SummaryBody,
  SummaryRootCausesPanel,
  summaryHeaderDescription,
} from "@/components/console/health/v2/SummaryView";
import { SUMMARY_HEADER_TYPE, SUMMARY_TITLE } from "@/components/console/health/v2/summary-model";
import { RootCausesHost } from "@/components/console/sentiment/RootCausesHost";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { SourcePicker } from "@/components/console/sources/SourcePicker";
import { billingSelfServe, fullAgentHealthPlanName } from "@/lib/platform/entitlements";
import { afterOutsideSupportSession } from "@/lib/platform/support-session";
import { trackProductEvent } from "@/lib/platform/telemetry";
import { hasSignals, windowOptionsForPlan } from "@/lib/readings/trace-signals/view";
import type { FixesModel } from "@/lib/views/fixes/types";
import { importIssues } from "@/lib/views/health/import-issues";
import { healthReportHref } from "@/lib/views/health/report-href";
import { issueFixLinks } from "@/lib/views/health/session-issues/fix-links";
import { type OneIssueListModel, oneListShown } from "@/lib/views/health/session-issues/one-list";
import { sourceParamOf } from "@/lib/views/sources/param";
import { type HealthBase, type HealthCore, type HealthSearch, healthReads } from "./reads";

export const metadata = { title: "Agent health" };

type AgentHealthPageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<HealthSearch>;
};

/** What a section needs to find the request's reads (`healthReads`, once per request). */
type At = { projectId: string; searchParams: Promise<HealthSearch> };

/**
 * Agent health: the Health score and what costs its points. The reading (without example turns:
 * an issue reads its own when it is opened), the decided state of the window, the tasks the
 * issues name and the fixes they open.
 *
 * Synchronous: the page draws its header (the title at once, the sentence and the actions each in
 * a small Suspense), then the body. Every read starts at once (`./reads`), and each section awaits
 * only its own: the notices and the states before a reading come with the reading, the score card
 * once the fixes it leads with are read, what the tasks came to, the issues and the session issues
 * row each when theirs land. Each read degrades on its own.
 *
 * Owned (ADR-0004): the project comes from the console scope (the session's organization, a 404
 * otherwise); the limits and plans from the entitlements port. The importer and the share dialog
 * are the edition's.
 */
export default function AgentHealthPage({ params, searchParams }: AgentHealthPageProps) {
  return (
    <Page>
      <ConsoleHeader
        title={SUMMARY_TITLE}
        {...SUMMARY_HEADER_TYPE}
        description={
          <Suspense fallback={<TextPlaceholder className="w-96 max-w-full" />}>
            {params.then(({ projectId }) => (
              <HealthDescription projectId={projectId} searchParams={searchParams} />
            ))}
          </Suspense>
        }
        actions={
          <Suspense fallback={<SummaryActionsSkeleton />}>
            {params.then(({ projectId }) => (
              <HealthActions projectId={projectId} searchParams={searchParams} />
            ))}
          </Suspense>
        }
      />
      <PageBody>
        <Suspense fallback={<SummarySkeleton />}>
          {params.then(({ projectId }) => (
            <HealthBody projectId={projectId} searchParams={searchParams} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}

async function HealthDescription(at: At) {
  const reads = healthReads(at.projectId, at.searchParams);
  const [base, reading] = await Promise.all([reads.base, reads.reading]);
  if (!base || !reading) return null;
  return summaryHeaderDescription({ projectName: base.project.name, ...reading });
}

async function HealthActions(at: At) {
  const reads = healthReads(at.projectId, at.searchParams);
  const [base, reading, sources, share] = await Promise.all([
    reads.base,
    reads.reading,
    reads.sources,
    reads.share,
  ]);
  if (!base || !reading) return null;
  return (
    <SummaryActions
      projectId={base.project.id}
      model={reading.model}
      state={reading.state}
      windowOptions={windowOptionsForPlan(base.limits.agentHealthWindowDays)}
      reportHref={healthReportHref(base.project.id, base.windowDays)}
      imports={reading.imports}
      share={share}
      sourcePicker={sources ? <SourcePicker sources={sources} /> : null}
      source={sourceParamOf(base.source)}
    />
  );
}

/**
 * The body once the reading and the window's state are read: the states before a reading, or the
 * reading, whose score, task outcomes and issues stream in behind their own boundaries.
 */
async function HealthBody(at: At) {
  const reads = healthReads(at.projectId, at.searchParams);
  const base = await reads.base;
  if (!base)
    return (
      <DatabaseUnavailableNotice>
        Agent health becomes available once setup finishes.
      </DatabaseUnavailableNotice>
    );
  const [core, stripOn, rootCausesOn] = await Promise.all([
    reads.core,
    reads.stripOn,
    reads.rootCausesOn,
  ]);
  if (!core) return null;
  const { project, organization, user } = base;
  const { model, state, imports } = core;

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
        ...(core.partial ? { partial_reading: true } : {}),
        ...(core.inferredTools ? { inferred_tools: true } : {}),
      },
    ),
  );

  const billingHref = billingSelfServe(organization)
    ? `/org/${encodeURIComponent(organization.slug)}/billing`
    : null;
  const score = readyScore(model);
  const strip = stripOn ? (
    <Suspense fallback={<TaskStripSkeleton />}>
      <HealthTaskStrip {...at} />
    </Suspense>
  ) : null;
  const body = (
    <SummaryBody
      projectId={project.id}
      model={model}
      state={state}
      imports={imports}
      windowOptions={windowOptionsForPlan(base.limits.agentHealthWindowDays)}
      billingHref={billingHref}
      partial={core.partial}
      hasApiKey={core.hasApiKey}
      content={
        <ReadingParts
          projectId={project.id}
          model={model}
          state={state}
          imports={imports}
          inferredTools={core.inferredTools}
          importIssues={imports ? importIssues(imports.list, imports.sourceLabel) : null}
          score={
            score ? (
              <Suspense fallback={<ScoreCardSkeleton strip={stripOn} />}>
                <HealthScore {...at} strip={strip} />
              </Suspense>
            ) : (
              <ReadingGap model={model} />
            )
          }
          tasksCard={
            !score && stripOn ? (
              <Suspense
                fallback={
                  <TasksCard>
                    <TaskStripSkeleton />
                  </TasksCard>
                }
              >
                <HealthTasksCard {...at} />
              </Suspense>
            ) : null
          }
          issues={
            <Suspense fallback={<IssuesSkeleton />}>
              <HealthIssues {...at} billingHref={billingHref} />
            </Suspense>
          }
        />
      }
    />
  );
  // Task completion opens its root causes in a panel over this page. The panel waits for the
  // analysis in its own Suspense, so the body never does.
  return rootCausesOn ? (
    <RootCausesHost
      key={project.id}
      panel={
        <Suspense
          fallback={
            <SummaryRootCausesPanel projectId={project.id} model={model} rootCauses={null} />
          }
        >
          <HealthRootCausesPanel {...at} />
        </Suspense>
      }
    >
      {body}
    </RootCausesHost>
  ) : (
    body
  );
}

async function HealthRootCausesPanel(at: At) {
  const reads = healthReads(at.projectId, at.searchParams);
  const [reading, rootCauses, taskCompletion] = await Promise.all([
    readingOf(at),
    reads.rootCauses,
    reads.taskCompletion,
  ]);
  if (!reading) return null;
  const { base, core } = reading;
  return (
    <SummaryRootCausesPanel
      projectId={base.project.id}
      model={core.model}
      rootCauses={rootCauses}
      taskCompletion={taskCompletion}
      taskEconomics={reads.taskEconomics}
      taskIssues={reads.taskIssues}
      listedRows={async () => {
        const [tasks, fixes, oneList] = await Promise.all([
          reads.tasks,
          reads.fixes,
          reads.oneList,
        ]);
        return listedRows({
          projectId: base.project.id,
          model: core.model,
          tasks,
          fixes,
          oneIssueList: oneIssueList(base, oneList, fixes),
        });
      }}
    />
  );
}

/** The one list, with each issue's fix as Fixes builds it; null when it is not shown. */
function oneIssueList(
  base: HealthBase,
  oneList: OneIssueListModel | null,
  fixes: Pick<FixesModel, "open" | "applied"> | null,
) {
  return oneListShown(oneList)
    ? { ...oneList, fixLinks: fixes ? issueFixLinks(base.project.id, fixes.open) : null }
    : null;
}

/** The reading and the scope a section past `HealthBody` draws from: both read by then. */
async function readingOf(at: At): Promise<{ base: HealthBase; core: HealthCore } | null> {
  const reads = healthReads(at.projectId, at.searchParams);
  const [base, core] = await Promise.all([reads.base, reads.core]);
  return base && core ? { base, core } : null;
}

async function HealthScore({ strip, ...at }: At & { strip: ReactNode }) {
  const reads = healthReads(at.projectId, at.searchParams);
  const [reading, fixes, oneList] = await Promise.all([readingOf(at), reads.fixes, reads.oneList]);
  if (!reading) return null;
  const { base, core } = reading;
  return (
    <ScoreCard
      projectId={base.project.id}
      model={core.model}
      tasks={null}
      fixes={fixes}
      oneIssueList={oneIssueList(base, oneList, fixes)}
      strip={strip}
    />
  );
}

async function HealthTaskStrip(at: At) {
  const reads = healthReads(at.projectId, at.searchParams);
  const [reading, taskCompletion, hallucinationRate] = await Promise.all([
    readingOf(at),
    reads.taskCompletion,
    reads.hallucinationRate,
  ]);
  if (!reading) return null;
  return taskStrip({ model: reading.core.model, taskCompletion, hallucinationRate });
}

async function HealthTasksCard(at: At) {
  const strip = await HealthTaskStrip(at);
  return strip ? <TasksCard>{strip}</TasksCard> : null;
}

async function HealthIssues({ billingHref, ...at }: At & { billingHref: string | null }) {
  const reads = healthReads(at.projectId, at.searchParams);
  const [reading, tasks, fixes, oneList, taskCompletion] = await Promise.all([
    readingOf(at),
    reads.tasks,
    reads.fixes,
    reads.oneList,
    reads.taskCompletion,
  ]);
  if (!reading) return null;
  const { base, core } = reading;
  return (
    <ReadingIssues
      projectId={base.project.id}
      model={core.model}
      tasks={tasks}
      fixes={fixes}
      oneIssueList={oneIssueList(base, oneList, fixes)}
      taskCompletion={taskCompletion}
      taskIssues={reads.taskIssues}
      issueTurn={reads.issueTurn}
      billingHref={billingHref}
      lockedPlan={fullAgentHealthPlanName()}
      sessionIssuesRow={
        // No skeleton: the row shows only behind `sessionIssues`, under the issues.
        <Suspense fallback={null}>
          <HealthSessionIssuesRow {...at} />
        </Suspense>
      }
    />
  );
}

async function HealthSessionIssuesRow(at: At) {
  const model = await healthReads(at.projectId, at.searchParams).sessionIssues;
  return model ? <SessionIssuesSummary model={model} /> : null;
}
