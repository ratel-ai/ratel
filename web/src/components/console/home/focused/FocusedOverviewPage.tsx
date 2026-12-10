import { Skeleton } from "@ratel/design-system/states";
import { type ReactNode, Suspense } from "react";
import {
  loadOverviewDashboardWidgets,
  loadOverviewHistory,
  restoreOverviewLayoutEntry,
  saveOverviewLayout,
  undoOverviewLayout,
} from "@/app/(console)/project/[projectId]/overview-actions";
import { AgentBudgetMeter } from "@/components/console/agent/AgentBudgetMeter";
import { LimitState } from "@/components/console/agent/AgentUsage";
import { OverviewAgentPanel } from "@/components/console/agent/OverviewAgentPanel";
import { OverviewSetupPanel } from "@/components/console/agent/OverviewSetupPanel";
import { ContextBreakdown } from "@/components/console/home/ContextBreakdown";
import { ContextPanel } from "@/components/console/home/ContextPanel";
import {
  agentInGrid,
  OverviewBody,
  OverviewFrame,
  OverviewStatus,
} from "@/components/console/home/focused/FocusedOverviewView";
import { OverviewGrid } from "@/components/console/home/focused/OverviewGrid";
import type { WidgetBodies } from "@/components/console/home/focused/widget-bodies";
import { NoModelCallsNotice } from "@/components/console/home/NoModelCallsNotice";
import { OverviewStatusSkeleton } from "@/components/console/home/OverviewSkeleton";
import { SetupGuide } from "@/components/console/home/SetupGuide";
import { TourLauncher } from "@/components/console/onboarding/TourLauncher";
import { cardDto } from "@/lib/agents/cards/dto";
import { memberCards } from "@/lib/agents/cards/list";
import { type RecentWorkRow, recentWork } from "@/lib/agents/cards/recent-work";
import { createDrizzleCardStore } from "@/lib/agents/cards/store";
import { agentsEnabled } from "@/lib/agents/gate";
import { budgetMeter } from "@/lib/agents/usage/meter";
import { composition } from "@/lib/composition";
import { hasUsableApiKey } from "@/lib/console/has-api-key";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import type { AgentBudgetAnswer } from "@/lib/contracts/entitlements";
import { timed } from "@/lib/contracts/timing-spans";
import { BASE_URL } from "@/lib/platform/app-config";
import { getDb } from "@/lib/platform/db/client";
import { checkAgentBudget } from "@/lib/platform/entitlements";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { overviewBriefing } from "@/lib/views/home/briefing";
import { CONTEXT_PEEK } from "@/lib/views/home/context-peek";
import { hasModelCall } from "@/lib/views/home/first-data";
import {
  type FocusedOverviewData,
  loadFocusedOverview,
  type TracesSeen,
} from "@/lib/views/home/focused-load";
import type { OverviewProject } from "@/lib/views/home/load";
import type { NeedsYouLoader } from "@/lib/views/home/needs-you";
import { parseOverviewWindow } from "@/lib/views/home/overview-model";
import { OVERVIEW_WIDGETS } from "@/lib/views/overview-layout/domain/layout";
import { pageLayout } from "@/lib/views/overview-layout/readers";
import { overviewSetupEnabled } from "@/lib/views/overview-layout/setup-gate";
import { projectEntitiesEnabled } from "@/lib/views/project-entities/flag";

type AgentLimitUpsellComponent = NonNullable<
  NonNullable<Awaited<ReturnType<NonNullable<typeof composition.ui>>>>["AgentLimitUpsell"]
>;
type LoadOrganization = Parameters<typeof loadFocusedOverview>[0]["organization"];

/**
 * Overview: the widgets, as this person arranged them. Only the layout is read before the first
 * byte: the header and the widgets' frames go out with it, and each section (the header's status,
 * the agent panel, the widgets, the context Panel) streams in behind its own Suspense boundary.
 * The reads are the same, started at once; the sections share them.
 */
export async function FocusedOverviewPage({
  project,
  organization,
  range,
  peek,
  offerTour,
  inSupportSession,
}: {
  project: OverviewProject;
  organization: LoadOrganization;
  range: string | string[] | undefined;
  peek: string | string[] | undefined;
  offerTour: boolean;
  inSupportSession: boolean;
}) {
  const window = parseOverviewWindow(range);
  const now = new Date();
  const contextOpen = peek === CONTEXT_PEEK;
  const layoutRead = timed("overview.layout", () => pageLayout(project.id));
  const agentRead = readAgent(project.id, now);
  const dataRead = Promise.all([layoutRead, agentRead]).then(([{ layout }, [agent]]) => {
    const needsYou = agent?.load;
    return timed(
      "overview.load",
      () =>
        loadFocusedOverview({
          project,
          organization,
          window,
          layout,
          now,
          contextOpen,
          ...(needsYou ? { needsYou } : {}),
          recentAlerts: agent?.setup === true,
        }),
      { attributes: { "overview.widgets": layout.length } },
    );
  });
  const linkedRead = projectEntitiesEnabled(organization);
  // Each read is awaited by a section; none may reject unseen before its section runs.
  for (const read of [agentRead, dataRead, linkedRead]) read.catch(() => {});

  const { layout, revision, undo, read } = await layoutRead;
  // No skeleton: the panel shows only with the `agents` flag, and most people have none.
  const agentPanel = (
    <Suspense fallback={null}>
      <AgentPanelSection
        agent={agentRead}
        data={dataRead}
        organizationId={organization.id}
        projectId={project.id}
        window={window}
      />
    </Suspense>
  );
  // With the setup (`overviewSetup`) the agent's panel is a cell of the grid.
  const inGrid = agentInGrid(layout);
  return (
    <OverviewFrame
      project={project}
      initial={{ layout, revision, undo }}
      // Read-only until the data says the project has telemetry, as the loaded page always was.
      telemetry={dataRead.then(({ hasTelemetry }) => hasTelemetry)}
      layoutActions={
        inSupportSession || !read
          ? null
          : {
              save: saveOverviewLayout.bind(null, project.id),
              undo: undoOverviewLayout.bind(null, project.id),
              restore: restoreOverviewLayoutEntry.bind(null, project.id),
              history: loadOverviewHistory.bind(null, project.id),
              dashboardWidgets: loadOverviewDashboardWidgets.bind(null, project.id),
            }
      }
      status={
        <Suspense fallback={<OverviewStatusSkeleton />}>
          <StatusSection data={dataRead} now={now} />
        </Suspense>
      }
      actions={
        // The tour points at the rail, which is a drawer below md.
        <span className="max-md:hidden">
          <TourLauncher
            autoStart={offerTour}
            isDemoProject={project.isDemo}
            surface="project_home"
            record={!inSupportSession}
          />
        </span>
      }
      agentPanel={inGrid ? undefined : agentPanel}
      body={
        // The person's widgets in their frames, each a skeleton until the data lands.
        <Suspense fallback={<OverviewGrid bodies={LOADING} items={{}} />}>
          <BodySection
            project={project}
            data={dataRead}
            linked={linkedRead}
            {...(inGrid ? { agentBlock: agentPanel } : {})}
          />
        </Suspense>
      }
      contextPanel={
        contextOpen ? (
          <Suspense
            fallback={
              <ContextPanel subtitle={contextSubtitle(window)}>
                <ContextSkeleton />
              </ContextPanel>
            }
          >
            <ContextSection data={dataRead} subtitle={contextSubtitle(window)} />
          </Suspense>
        ) : null
      }
    />
  );
}

type OverviewData = FocusedOverviewData;
type AgentRead = ReturnType<typeof readAgent>;

/** No widget has its data yet: each card draws its skeleton. */
const LOADING = Object.fromEntries(OVERVIEW_WIDGETS.map((id) => [id, null])) as WidgetBodies;

/** The project agent for this member, and the edition's UI for its limit. */
function readAgent(projectId: string, now: Date) {
  return Promise.all([
    timed("overview.agent", () => agentOnOverview(projectId, now)),
    composition.ui?.(),
  ]);
}

async function StatusSection({ data, now }: { data: Promise<OverviewData>; now: Date }) {
  return <OverviewStatus data={await data} now={now} />;
}

async function AgentPanelSection({
  agent,
  data,
  organizationId,
  projectId,
  window,
}: {
  agent: AgentRead;
  data: Promise<OverviewData>;
  organizationId: string;
  projectId: string;
  window: number;
}) {
  const [[loaded, ui], { needs_you, metrics }] = await Promise.all([agent, data]);
  if (!loaded) return null;
  const Upsell = ui?.AgentLimitUpsell;
  const initial = needs_you && needs_you !== "failed" ? needs_you.cards : [];
  const recent = await loadOrFallback({
    operation: "overview_recent_work",
    distinctId: `project:${projectId}`,
    fallback: [] as RecentWorkRow[],
    load: loaded.recent,
  });
  if (loaded.setup) {
    return (
      <OverviewSetupPanel
        initial={initial}
        recent={recent}
        notice={agentBudgetNotice(loaded.limit, Upsell, organizationId)}
      />
    );
  }
  // The agent's briefing above its cards: one sentence on the window's runs.
  const read = metrics && metrics !== "failed" ? metrics : null;
  const briefing = overviewBriefing({
    window,
    traces: read?.traces ?? null,
    previous: read?.previous ?? null,
  });
  return (
    <OverviewAgentPanel
      initial={initial}
      briefing={briefing}
      recent={recent}
      notice={agentLimitNotice(loaded.limit, Upsell, organizationId)}
    />
  );
}

async function BodySection({
  project,
  data,
  linked,
  agentBlock,
}: {
  project: OverviewProject;
  data: Promise<OverviewData>;
  linked: Promise<boolean>;
  /** The agent's panel, for the grid's agent cell. */
  agentBlock?: ReactNode;
}) {
  const [loaded, isLinked] = await Promise.all([data, linked]);
  // The setup guide shows until the first event, and points at the key onboarding made.
  const hasApiKey = !loaded.hasTelemetry && (await hasUsableApiKey(project.id));
  // Spans in, but no model call among them: say why cost, tokens and intents stay empty.
  const noModelCalls = await spansCarryNoModelCall(project.id, loaded.tracesSeen);
  return (
    <OverviewBody
      data={loaded}
      linked={isLinked}
      notice={noModelCalls ? <NoModelCallsNotice /> : null}
      {...(agentBlock !== undefined ? { agentBlock } : {})}
      setup={
        <SetupGuide
          projectId={project.id}
          hasApiKey={hasApiKey}
          endpoint={`${BASE_URL}/v1/traces`}
          serviceName={project.slug}
        />
      }
    />
  );
}

async function ContextSection({
  data,
  subtitle,
}: {
  data: Promise<OverviewData>;
  subtitle: string;
}) {
  const { context } = await data;
  if (!context) return null;
  return (
    <ContextPanel subtitle={subtitle}>
      <ContextBreakdown
        split={context.split}
        suggestions={context.suggestions}
        promptCacheHitRate={context.promptCacheHitRate}
      />
    </ContextPanel>
  );
}

function contextSubtitle(window: number) {
  return `Tokens sent to the model, last ${window} days`;
}

/** The context Panel's body while it loads: the split bar, then a few suggestions. */
function ContextSkeleton() {
  return (
    <div role="status" aria-busy="true" className="flex flex-col gap-4">
      <span className="sr-only">Loading where your context goes</span>
      <Skeleton className="h-6 w-full" />
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-16 w-full" />
    </div>
  );
}

/**
 * Whether the project's spans hold no model call. Only asked once spans are known to exist
 * (`tracesSeen` is not "none"); a failed read shows no notice.
 */
async function spansCarryNoModelCall(
  projectId: string,
  tracesSeen: TracesSeen | null,
): Promise<boolean> {
  if (tracesSeen === null || tracesSeen === "none") return false;
  return loadOrFallback({
    operation: "overview_has_model_call",
    distinctId: `project:${projectId}`,
    fallback: false,
    load: async () => !(await hasModelCall(projectId)),
  });
}

/**
 * The project agent on the Overview, with the `agents` flag on for the signed-in member: their
 * cards and their limit state (the Free budget), and whether it works as a setup
 * (`overviewSetup`). Undefined otherwise.
 */
async function agentOnOverview(
  projectId: string,
  now: Date,
): Promise<
  | {
      load: NeedsYouLoader;
      limit: AgentBudgetAnswer;
      recent: () => Promise<RecentWorkRow[]>;
      setup: boolean;
    }
  | undefined
> {
  const scope = await findProjectScope(projectId);
  if (!scope) return undefined;
  const actor = scope.user.externalId;
  const on = await agentsEnabled({
    projectId: scope.project.id,
    organizationId: scope.organization.id,
    actor,
  }).catch(() => false);
  if (!on) return undefined;
  const subject = { projectId: scope.project.id, organizationId: scope.organization.id, actor };
  const [limit, setup] = await Promise.all([
    checkAgentBudget({ organizationId: scope.organization.id, userId: actor }),
    overviewSetupEnabled(subject).catch(() => false),
  ]);
  const store = createDrizzleCardStore(getDb());
  return {
    limit,
    setup,
    // What the agent's cards came to lately: the finished ones the member can see.
    recent: async () =>
      recentWork(
        await store.listCards(projectId, {
          statuses: ["resolved", "acknowledged", "failed"],
          limit: 20,
          viewer: actor,
        }),
        { viewer: actor, now },
      ),
    load: async () => {
      const listed = await memberCards(store, projectId, actor, now);
      return { cards: listed.cards.map(cardDto), settings: listed.settings, limit };
    },
  };
}

/** The setup Overview's limit state: a budget meter, with the edition's upsell; null when fine. */
function agentBudgetNotice(
  limit: AgentBudgetAnswer,
  Upsell: AgentLimitUpsellComponent | undefined,
  organizationId: string,
) {
  const meter = budgetMeter(limit);
  if (!meter) return null;
  const cap = limit.allowed ? limit.warning?.cap : limit.cap;
  return (
    <AgentBudgetMeter
      meter={meter}
      upsell={
        Upsell && cap ? (
          <Upsell cap={cap} refused={!limit.allowed} organizationId={organizationId} />
        ) : null
      }
    />
  );
}

/** Above the agent panel: the limit state (spec 9.1) and the edition's upsell; null when fine. */
function agentLimitNotice(
  limit: AgentBudgetAnswer,
  Upsell: AgentLimitUpsellComponent | undefined,
  organizationId: string,
) {
  if (limit.allowed && !limit.warning) return null;
  const cap = limit.allowed ? limit.warning?.cap : limit.cap;
  return (
    <div className="flex flex-col gap-1.5">
      <LimitState limit={limit} />
      {Upsell && cap ? (
        <Upsell cap={cap} refused={!limit.allowed} organizationId={organizationId} />
      ) : null}
    </div>
  );
}
