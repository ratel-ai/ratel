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
import { FocusedOverviewView } from "@/components/console/home/focused/FocusedOverviewView";
import { NoModelCallsNotice } from "@/components/console/home/NoModelCallsNotice";
import { SetupGuide } from "@/components/console/home/SetupGuide";
import { TourLauncher } from "@/components/console/onboarding/TourLauncher";
import { cardDto } from "@/lib/agents/cards/dto";
import { memberCards } from "@/lib/agents/cards/list";
import { createDrizzleCardStore } from "@/lib/agents/cards/store";
import { agentsEnabled } from "@/lib/agents/gate";
import { overviewSetupEnabled } from "@/lib/agents/overview/gate";
import { budgetMeter } from "@/lib/agents/usage/meter";
import { composition } from "@/lib/composition";
import { hasUsableApiKey } from "@/lib/console/has-api-key";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import type { AgentBudgetAnswer } from "@/lib/contracts/entitlements";
import { BASE_URL } from "@/lib/platform/app-config";
import { getDb } from "@/lib/platform/db/client";
import { checkAgentBudget } from "@/lib/platform/entitlements";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { overviewBriefing } from "@/lib/views/home/briefing";
import { CONTEXT_PEEK } from "@/lib/views/home/context-peek";
import { hasModelCall } from "@/lib/views/home/first-data";
import { loadFocusedOverview, type TracesSeen } from "@/lib/views/home/focused-load";
import type { OverviewProject } from "@/lib/views/home/load";
import type { NeedsYouLoader } from "@/lib/views/home/needs-you";
import { parseOverviewWindow } from "@/lib/views/home/overview-model";
import { type RecentWorkRow, recentWork } from "@/lib/views/home/recent-work";
import { pageLayout } from "@/lib/views/overview-layout/readers";
import { projectEntitiesEnabled } from "@/lib/views/project-entities/flag";

type AgentLimitUpsellComponent = NonNullable<
  NonNullable<Awaited<ReturnType<NonNullable<typeof composition.ui>>>>["AgentLimitUpsell"]
>;
type LoadOrganization = Parameters<typeof loadFocusedOverview>[0]["organization"];

/** Overview: the widgets, as this person arranged them. */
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
  const { layout, revision, undo, read } = await pageLayout(project.id);
  const [agent, ui] = await Promise.all([agentOnOverview(project.id, now), composition.ui?.()]);
  const Upsell = ui?.AgentLimitUpsell;
  const needsYou = agent?.load;
  const [data, linked, recent] = await Promise.all([
    loadFocusedOverview({
      project,
      organization,
      window,
      layout,
      now,
      contextOpen: peek === CONTEXT_PEEK,
      ...(needsYou ? { needsYou } : {}),
    }),
    projectEntitiesEnabled(organization),
    agent
      ? loadOrFallback({
          operation: "overview_recent_work",
          distinctId: `project:${project.id}`,
          fallback: [] as RecentWorkRow[],
          load: agent.recent,
        })
      : ([] as RecentWorkRow[]),
  ]);
  // The agent's briefing above its cards: one sentence on the window's runs.
  const metrics = data.metrics && data.metrics !== "failed" ? data.metrics : null;
  const briefing = overviewBriefing({
    window,
    traces: metrics?.traces ?? null,
    previous: metrics?.previous ?? null,
  });
  // The setup guide shows until the first event, and points at the key onboarding made.
  const hasApiKey = !data.hasTelemetry && (await hasUsableApiKey(project.id));
  // Spans in, but no model call among them: say why cost, tokens and intents stay empty.
  const noModelCalls = await spansCarryNoModelCall(project.id, data.tracesSeen);
  return (
    <FocusedOverviewView
      data={data}
      now={now}
      linked={linked}
      saved={{ revision, undo }}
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
      agentPanel={
        agent?.setup ? (
          <OverviewSetupPanel
            initial={data.needs_you && data.needs_you !== "failed" ? data.needs_you.cards : []}
            briefing={briefing}
            recent={recent}
            notice={agentBudgetNotice(agent.limit, Upsell, organization.id)}
          />
        ) : agent ? (
          <OverviewAgentPanel
            initial={data.needs_you && data.needs_you !== "failed" ? data.needs_you.cards : []}
            briefing={briefing}
            recent={recent}
            notice={agentLimitNotice(agent.limit, Upsell, organization.id)}
          />
        ) : null
      }
      notice={noModelCalls ? <NoModelCallsNotice /> : null}
      setup={
        <SetupGuide
          projectId={project.id}
          hasApiKey={hasApiKey}
          endpoint={`${BASE_URL}/v1/traces`}
          serviceName={project.slug}
        />
      }
      contextPanel={
        data.context ? (
          <ContextPanel subtitle={`Tokens sent to the model, last ${window} days`}>
            <ContextBreakdown
              split={data.context.split}
              suggestions={data.context.suggestions}
              promptCacheHitRate={data.context.promptCacheHitRate}
            />
          </ContextPanel>
        ) : null
      }
    />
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
