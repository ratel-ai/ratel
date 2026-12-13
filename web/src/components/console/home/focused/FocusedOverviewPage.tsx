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
import { OverviewSetupPanel } from "@/components/console/agent/OverviewSetupPanel";
import { ContextBreakdown } from "@/components/console/home/ContextBreakdown";
import { ContextPanel } from "@/components/console/home/ContextPanel";
import {
  agentInGrid,
  OverviewFrame,
  OverviewStatus,
  OverviewWidgets,
} from "@/components/console/home/focused/FocusedOverviewView";
import { itemBodies, itemFrames } from "@/components/console/home/focused/item-bodies";
import { OverviewGrid } from "@/components/console/home/focused/OverviewGrid";
import {
  type WidgetBodies,
  type WidgetData,
  widgetBody,
} from "@/components/console/home/focused/widget-bodies";
import { NoModelCallsNotice } from "@/components/console/home/NoModelCallsNotice";
import { OverviewStatusSkeleton, WidgetSkeleton } from "@/components/console/home/OverviewSkeleton";
import { SetupGuide } from "@/components/console/home/SetupGuide";
import { OnboardingChecklist } from "@/components/console/onboarding/flow/OnboardingChecklist";
import { TourLauncher } from "@/components/console/onboarding/TourLauncher";
import { cardDto } from "@/lib/agents/cards/dto";
import { memberCards } from "@/lib/agents/cards/list";
import { type RecentWorkRow, recentWork } from "@/lib/agents/cards/recent-work";
import { createDrizzleCardStore, type DoneCount } from "@/lib/agents/cards/store";
import { budgetMeter } from "@/lib/agents/usage/meter";
import { composition } from "@/lib/composition";
import { hasUsableApiKey } from "@/lib/console/has-api-key";
import { flowForMember } from "@/lib/console/onboarding/flow/member";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import type { AgentBudgetAnswer } from "@/lib/contracts/entitlements";
import { timed } from "@/lib/contracts/timing-spans";
import { BASE_URL } from "@/lib/platform/app-config";
import { getDb } from "@/lib/platform/db/client";
import { checkAgentBudget } from "@/lib/platform/entitlements";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { CONTEXT_PEEK } from "@/lib/views/home/context-peek";
import { hasModelCall } from "@/lib/views/home/first-data";
import {
  type LimitOrganization,
  readNeedsYou,
  type TracesSeen,
} from "@/lib/views/home/focused-load";
import type { OverviewProject } from "@/lib/views/home/load";
import type { NeedsYouLoader } from "@/lib/views/home/needs-you";
import { type OverviewWindow, parseOverviewWindow } from "@/lib/views/home/overview-model";
import {
  getOverviewAttention,
  getOverviewBase,
  getOverviewContext,
  getOverviewDashboards,
  getOverviewLayout,
  getOverviewMetrics,
  getOverviewRange,
  preloadOverview,
  type ReadWidgetId,
  requestNow,
  WIDGET_READS,
} from "@/lib/views/home/overview-page-reads";
import {
  OVERVIEW_WIDGETS,
  type OverviewItemId,
  type OverviewLayout,
  type OverviewWidgetId,
  placementTitle,
  visibleWidgets,
} from "@/lib/views/overview-layout/domain/layout";

type AgentLimitUpsellComponent = NonNullable<
  NonNullable<Awaited<ReturnType<NonNullable<typeof composition.ui>>>>["AgentLimitUpsell"]
>;
type LoadOrganization = LimitOrganization;

/**
 * Overview: the widgets, as this person arranged them. Only the layout is read before the first
 * byte: the header and the widgets' frames go out with it. Each section (the header's status, the
 * agent panel, each widget, the context Panel) then calls its own reads and streams in behind its
 * own Suspense boundary as soon as they are back: a slow widget holds back only its own card. The
 * reads are cached per request (`overview-page-reads`), so one that several sections call runs once.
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
  const now = requestNow();
  const contextOpen = peek === CONTEXT_PEEK;
  const at = { projectId: project.id, window };
  const layoutRead = getOverviewLayout(project.id);
  const agentRead = readAgent(project.id, now);
  // The read is awaited by a section; it may not reject unseen before its section runs.
  agentRead.catch(() => {});

  const { layout, revision, undo, read } = await layoutRead;
  preloadOverview(
    project.id,
    window,
    visibleWidgets(layout)
      .map(({ id }) => id)
      .filter(hasOwnRead),
    { context: contextOpen },
  );
  // No skeleton: the panel streams in after the widgets, with no placeholder.
  const agentPanel = (
    <Suspense fallback={null}>
      <AgentPanelSection
        agent={agentRead}
        projectId={project.id}
        organizationId={organization.id}
        window={window}
      />
    </Suspense>
  );
  // With the agent's block in the layout, the agent's panel is a cell of the grid.
  const inGrid = agentInGrid(layout);
  return (
    <OverviewFrame
      project={project}
      initial={{ layout, revision, undo }}
      // Read-only until the data says the project has telemetry, as the loaded page always was.
      telemetry={getOverviewBase(project.id, window).then(({ hasTelemetry }) => hasTelemetry)}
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
          <StatusSection {...at} now={now} />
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
      onboarding={
        // No skeleton: the checklist shows only with `onboardingFlow` on and steps left.
        project.isDemo ? null : (
          <Suspense fallback={null}>
            <OnboardingSection
              project={project}
              organizationId={organization.id}
              canDismiss={!inSupportSession}
            />
          </Suspense>
        )
      }
      agentPanel={inGrid ? undefined : agentPanel}
      body={
        // The person's widgets in their frames, each a skeleton until its own data lands.
        <Suspense fallback={<OverviewGrid bodies={LOADING} items={{}} />}>
          <BodySection
            {...at}
            project={project}
            layout={layout}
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
            <ContextSection {...at} subtitle={contextSubtitle(window)} />
          </Suspense>
        ) : null
      }
    />
  );
}

type AgentRead = ReturnType<typeof readAgent>;
/** What every section reads by: the project and the window. */
type At = { projectId: string; window: OverviewWindow };

/** No widget has its data yet: each card draws its skeleton. */
const LOADING = Object.fromEntries(OVERVIEW_WIDGETS.map((id) => [id, null])) as WidgetBodies;

function isOverviewWidget(id: OverviewItemId): id is OverviewWidgetId {
  return (OVERVIEW_WIDGETS as readonly string[]).includes(id);
}

/** A widget with a read of its own: not the agent's block, which is the agent's panel. */
function hasOwnRead(id: OverviewItemId): id is ReadWidgetId {
  return isOverviewWidget(id) && id !== "agent";
}

/** The project agent for this member, and the edition's UI for its limit. */
function readAgent(projectId: string, now: Date) {
  return Promise.all([
    timed("overview.agent", () => agentOnOverview(projectId, now)),
    composition.ui?.(),
  ]);
}

async function StatusSection({ projectId, window, now }: At & { now: Date }) {
  return <OverviewStatus data={await getOverviewBase(projectId, window)} now={now} />;
}

/**
 * The setup steps left, with `onboardingFlow` on for this member. A failed read shows nothing: the
 * checklist is a reminder, the Overview works without it.
 */
async function OnboardingSection({
  project,
  organizationId,
  canDismiss,
}: {
  project: OverviewProject;
  organizationId: string;
  canDismiss: boolean;
}) {
  const flow = await loadOrFallback({
    operation: "overview_onboarding_checklist",
    distinctId: `project:${project.id}`,
    fallback: null,
    load: async () => {
      const scope = await findProjectScope(project.id);
      return flowForMember({ id: project.id, organizationId }, scope?.user.externalId);
    },
  });
  if (!flow) return null;
  return <OnboardingChecklist projectId={project.id} flow={flow} canDismiss={canDismiss} />;
}

async function AgentPanelSection({
  agent,
  projectId,
  organizationId,
  window,
}: {
  agent: AgentRead;
  projectId: string;
  organizationId: string;
  window: OverviewWindow;
}) {
  const [loaded, ui] = await agent;
  if (!loaded) return null;
  const Upsell = ui?.AgentLimitUpsell;
  const [needsYou, recent, top] = await Promise.all([
    readNeedsYou(projectId, loaded.load),
    loadOrFallback({
      operation: "overview_recent_work",
      distinctId: `project:${projectId}`,
      fallback: [] as RecentWorkRow[],
      load: loaded.recent,
    }),
    cycleNumbers(projectId, window, loaded.done),
  ]);
  const initial = needsYou !== "failed" ? needsYou.cards : [];
  return (
    <OverviewSetupPanel
      initial={initial}
      recent={recent}
      notice={agentBudgetNotice(loaded.limit, Upsell, organizationId)}
      top={top}
    />
  );
}

/**
 * The cycle row's numbers for the window (FCI-42): the runs read, Agent health's issue
 * count, and the cards done. Each read that fails is null, shown as a dash; the cards that wait
 * are counted by the panel, live.
 */
async function cycleNumbers(
  projectId: string,
  window: OverviewWindow,
  done: (range: { since: Date; until: Date }) => Promise<DoneCount>,
) {
  const distinctId = `project:${projectId}`;
  const [metrics, attention, shipped] = await Promise.all([
    getOverviewMetrics(projectId, window).catch(() => "failed" as const),
    getOverviewAttention(projectId, window).catch(() => null),
    loadOrFallback({
      operation: "overview_cards_done",
      distinctId,
      fallback: null,
      load: async () => (await done(await getOverviewRange(projectId, window))).done,
    }),
  ]);
  return {
    window,
    runsRead: metrics === "failed" ? null : metrics.traces.count,
    problemsFound: attention?.issueCount ?? null,
    shipped,
  };
}

/**
 * The grid, once the base is in (the setup guide without telemetry). Each of the person's widgets
 * streams in its own boundary; the dashboard widgets' frames need their read first.
 */
async function BodySection({
  projectId,
  window,
  project,
  layout,
  agentBlock,
}: At & {
  project: OverviewProject;
  layout: OverviewLayout;
  /** The agent's panel, for the grid's agent cell. */
  agentBlock?: ReactNode;
}) {
  const base = await getOverviewBase(projectId, window);
  // The setup guide shows until the first event, and points at the key onboarding made.
  const [hasApiKey, noModelCalls, dashboards] = await Promise.all([
    !base.hasTelemetry && hasUsableApiKey(projectId),
    // Spans in, but no model call among them: say why cost, tokens and intents stay empty.
    spansCarryNoModelCall(projectId, base.tracesSeen),
    getOverviewDashboards(projectId, window),
  ]);
  const visible = new Map(visibleWidgets(layout).map((card) => [card.id, card]));
  const widgets = Object.fromEntries(
    OVERVIEW_WIDGETS.map((id) => {
      const card = visible.get(id);
      return [
        id,
        // The agent's block is its panel, given by the page.
        card && id !== "agent" ? (
          <Suspense
            key={id}
            fallback={<WidgetSkeleton label={`Loading ${placementTitle(card)}`} />}
          >
            <WidgetSection id={id} projectId={projectId} window={window} />
          </Suspense>
        ) : null,
      ];
    }),
  ) as Record<OverviewWidgetId, ReactNode>;
  const items = { ...base, layout, dashboards };
  return (
    <OverviewWidgets
      hasTelemetry={base.hasTelemetry}
      bodies={{ ...widgets, ...itemBodies(items) }}
      items={itemFrames(items)}
      notice={noModelCalls ? <NoModelCallsNotice /> : null}
      {...(agentBlock !== undefined ? { agentBlock } : {})}
      setup={
        <SetupGuide
          projectId={project.id}
          hasApiKey={Boolean(hasApiKey)}
          endpoint={`${BASE_URL}/v1/traces`}
          serviceName={project.slug}
        />
      }
    />
  );
}

/** One widget: its own read, then its body. */
async function WidgetSection({ id, projectId, window }: At & { id: ReadWidgetId }) {
  const [base, data] = await Promise.all([
    getOverviewBase(projectId, window),
    WIDGET_READS[id](projectId, window),
  ]);
  // The Agents and MCP servers pages always exist: the map links to them.
  return widgetBody(id, { ...base, [id]: data } as WidgetData, true);
}

async function ContextSection({ projectId, window, subtitle }: At & { subtitle: string }) {
  const context = await getOverviewContext(projectId, window);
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
 * The project agent on the Overview for the signed-in member: their cards and their limit state
 * (the Free budget). Undefined when they are not a member of the project.
 */
async function agentOnOverview(
  projectId: string,
  now: Date,
): Promise<
  | {
      load: NeedsYouLoader;
      limit: AgentBudgetAnswer;
      recent: () => Promise<RecentWorkRow[]>;
      /** The cards the member sees that were done in the range (`countDone`). */
      done: (range: { since: Date; until: Date }) => Promise<DoneCount>;
    }
  | undefined
> {
  const scope = await findProjectScope(projectId);
  if (!scope) return undefined;
  const actor = scope.user.externalId;
  const limit = await checkAgentBudget({ organizationId: scope.organization.id, userId: actor });
  const store = createDrizzleCardStore(getDb());
  return {
    limit,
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
    done: (range) => store.countDone(projectId, { ...range, viewer: actor }),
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
