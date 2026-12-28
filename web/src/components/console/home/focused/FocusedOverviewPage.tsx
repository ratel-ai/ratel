import { Skeleton } from "@ratel/design-system/states";
import { cache, type ReactNode, Suspense } from "react";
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
  OverviewSections,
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
import { SpendBreakdown } from "@/components/console/home/SpendBreakdown";
import { OnboardingChecklist } from "@/components/console/onboarding/flow/OnboardingChecklist";
import { TourLauncher } from "@/components/console/onboarding/TourLauncher";
import { cardDtos } from "@/lib/agents/cards/dto";
import { memberCards } from "@/lib/agents/cards/list";
import { type RecentWorkRow, recentWork } from "@/lib/agents/cards/recent-work";
import { createDrizzleCardStore } from "@/lib/agents/cards/store";
import { memberSetupCard } from "@/lib/agents/cards/wiring";
import { agentModelConfig } from "@/lib/agents/config";
import { budgetMeter } from "@/lib/agents/usage/meter";
import { composition } from "@/lib/composition";
import { hasUsableApiKey } from "@/lib/console/has-api-key";
import { projectRoot } from "@/lib/console/navigation";
import { readOnboardingFlow } from "@/lib/console/onboarding/flow/readers";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import type { AgentBudgetAnswer } from "@/lib/contracts/entitlements";
import { timed } from "@/lib/contracts/timing-spans";
import { BASE_URL } from "@/lib/platform/app-config";
import { getDb } from "@/lib/platform/db/client";
import { checkAgentBudget } from "@/lib/platform/entitlements";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import { CONTEXT_PEEK } from "@/lib/views/home/context-peek";
import { hasModelCall } from "@/lib/views/home/first-data";
import {
  type LimitOrganization,
  readNeedsYou,
  type TracesSeen,
} from "@/lib/views/home/focused-load";
import type { OverviewProject } from "@/lib/views/home/load";
import type { NeedsYouLoader } from "@/lib/views/home/needs-you";
import { DEFAULT_OVERVIEW_WINDOW, type OverviewWindow } from "@/lib/views/home/overview-model";
import {
  getOverviewBase,
  getOverviewContext,
  getOverviewDashboards,
  getOverviewLayout,
  getOverviewSpend,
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
 * Overview's body: the widgets, as this person arranged them. The page draws the header first
 * (`OverviewLayoutHost`, with `OverviewHeaderStatus`); here only the layout is read before the
 * widgets' frames go out. Each section (the agent panel, each widget, the context Panel) then
 * calls its own reads and streams in behind its own Suspense boundary as soon as they are back: a
 * slow widget holds back only its own card. The reads are cached per request
 * (`overview-page-reads`), so one that several sections call runs once.
 */
export async function FocusedOverviewPage({
  project,
  organization,
  peek,
  inSupportSession,
}: {
  project: OverviewProject;
  organization: LoadOrganization;
  peek: string | string[] | undefined;
  inSupportSession: boolean;
}) {
  const window = DEFAULT_OVERVIEW_WINDOW;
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
      />
    </Suspense>
  );
  // With the agent's block in the layout, the agent's panel is a cell of the grid.
  const inGrid = agentInGrid(layout);
  return (
    <OverviewSections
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
      onboarding={
        // No skeleton: the checklist shows only with steps left.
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
          <ContextPanel subtitle={`Spend and tokens sent to the model, last ${window} days`}>
            <div className="flex flex-col gap-6">
              <Suspense fallback={<SpendSkeleton />}>
                <SpendSection {...at} />
              </Suspense>
              <Suspense fallback={<ContextSkeleton />}>
                <ContextSection {...at} />
              </Suspense>
            </div>
          </ContextPanel>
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

/**
 * The header's status (how data arrives, and Edit) for the page that draws its header first: its
 * own read, in its own Suspense, beside the title.
 */
export function OverviewHeaderStatus({ projectId }: { projectId: string }) {
  return (
    <Suspense fallback={<OverviewStatusSkeleton />}>
      <StatusSection projectId={projectId} window={DEFAULT_OVERVIEW_WINDOW} now={requestNow()} />
    </Suspense>
  );
}

/** The header's Take the tour, after the status. The tour points at the rail, a drawer below md. */
export function OverviewHeaderTour({
  isDemo,
  offerTour,
  inSupportSession,
}: {
  isDemo: boolean;
  offerTour: boolean;
  inSupportSession: boolean;
}) {
  return (
    <span className="max-md:hidden">
      <TourLauncher
        autoStart={offerTour}
        isDemoProject={isDemo}
        agentHasModel={agentModelConfig() !== null}
        surface="project_home"
        record={!inSupportSession}
      />
    </span>
  );
}

async function StatusSection({ projectId, window, now }: At & { now: Date }) {
  return <OverviewStatus data={await getOverviewBase(projectId, window)} now={now} />;
}

/**
 * The setup steps left. A failed read shows nothing: the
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
  const read = await loadOrFallback({
    operation: "overview_onboarding_checklist",
    distinctId: `project:${project.id}`,
    fallback: null,
    load: () =>
      Promise.all([
        readOnboardingFlow({ id: project.id, organizationId }),
        readSetupCard(project.id),
      ]),
  });
  if (!read) return null;
  const [flow, setupCard] = read;
  return (
    <OnboardingChecklist
      projectId={project.id}
      flow={flow}
      canDismiss={canDismiss}
      // The agent's cards on this page ask this member to connect GitHub: one ask, not two. Also
      // once they dismissed that card: they said no here already.
      askedElsewhere={setupCard ? "github" : null}
    />
  );
}

/** Ratel's own card for this member, also one they dismissed: one read for the page's sections. */
const readSetupCard = cache(async (projectId: string) => {
  const scope = await findProjectScope(projectId);
  if (!scope) return null;
  const { project, organization, user, role } = scope;
  return memberSetupCard(async () => ({ kind: "member", role }), isRestrictedBySupportSession).read(
    {
      projectId: project.id,
      organizationId: organization.id,
      actor: user.externalId,
      name: user.name ?? user.externalId,
    },
  );
});

async function AgentPanelSection({
  agent,
  projectId,
  organizationId,
}: {
  agent: AgentRead;
  projectId: string;
  organizationId: string;
}) {
  const [loaded, ui] = await agent;
  if (!loaded) return null;
  const Upsell = ui?.AgentLimitUpsell;
  const [needsYou, recent] = await Promise.all([
    readNeedsYou(projectId, loaded.load),
    loadOrFallback({
      operation: "overview_recent_work",
      distinctId: `project:${projectId}`,
      fallback: [] as RecentWorkRow[],
      load: loaded.recent,
    }),
  ]);
  const initial = needsYou !== "failed" ? needsYou.cards : [];
  return (
    <OverviewSetupPanel
      initial={initial}
      recent={recent}
      notice={agentBudgetNotice(loaded.limit, Upsell, organizationId)}
    />
  );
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

/** What the spend paid for: its own read, which runs only when the Panel is open. */
async function SpendSection({ projectId, window }: At) {
  const { split, unpricedCalls } = await getOverviewSpend(projectId, window);
  if (split === "failed")
    return <p className="text-sm text-fg-muted">The parts of the spend did not load.</p>;
  return (
    <SpendBreakdown
      split={split}
      unpricedCalls={unpricedCalls}
      settingsHref={`${projectRoot(projectId)}/settings`}
    />
  );
}

async function ContextSection({ projectId, window }: At) {
  const context = await getOverviewContext(projectId, window);
  if (!context) return <p className="text-sm text-fg-muted">The context breakdown did not load.</p>;
  return (
    <ContextBreakdown
      split={context.split}
      suggestions={context.suggestions}
      promptCacheHitRate={context.promptCacheHitRate}
    />
  );
}

/** The spend's parts while they load: the total, then a line per part. */
function SpendSkeleton() {
  return (
    <div role="status" aria-busy="true" className="flex flex-col gap-3">
      <span className="sr-only">Loading what the spend paid for</span>
      <Skeleton className="h-5 w-40" />
      {["cacheWrite", "cacheRead", "uncachedInput", "output"].map((part) => (
        <Skeleton key={part} className="h-5 w-full" />
      ))}
    </div>
  );
}

/** The context breakdown while it loads: the split bar, then a few suggestions. */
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
    load: async () => {
      const listed = await memberCards(store, projectId, actor, now, () =>
        readSetupCard(projectId),
      );
      return { cards: await cardDtos(projectId, listed.cards), settings: listed.settings, limit };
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
