import {
  loadOverviewDashboardWidgets,
  loadOverviewHistory,
  restoreOverviewLayoutEntry,
  saveOverviewLayout,
  undoOverviewLayout,
} from "@/app/(console)/project/[projectId]/overview-actions";
import { NeedsYouWidget } from "@/components/console/agent/NeedsYouWidget";
import { ContextBreakdown } from "@/components/console/home/ContextBreakdown";
import { ContextPanel } from "@/components/console/home/ContextPanel";
import { FocusedOverviewView } from "@/components/console/home/focused/FocusedOverviewView";
import { SetupGuide } from "@/components/console/home/SetupGuide";
import { TourLauncher } from "@/components/console/onboarding/TourLauncher";
import { cardDto } from "@/lib/agents/cards/dto";
import { memberCards } from "@/lib/agents/cards/list";
import { createDrizzleCardStore } from "@/lib/agents/cards/store";
import { agentsEnabled } from "@/lib/agents/gate";
import { composition } from "@/lib/composition";
import { hasUsableApiKey } from "@/lib/console/has-api-key";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { BASE_URL } from "@/lib/platform/app-config";
import { getDb } from "@/lib/platform/db/client";
import { checkAgentBudget } from "@/lib/platform/entitlements";
import { CONTEXT_PEEK } from "@/lib/views/home/context-peek";
import { loadFocusedOverview } from "@/lib/views/home/focused-load";
import type { OverviewProject } from "@/lib/views/home/load";
import type { NeedsYouLoader } from "@/lib/views/home/needs-you";
import { parseOverviewWindow } from "@/lib/views/home/overview-model";
import { pageLayout } from "@/lib/views/overview-layout/readers";
import { projectEntitiesEnabled } from "@/lib/views/project-entities/flag";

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
  const [needsYou, ui] = await Promise.all([needsYouLoader(project.id, now), composition.ui?.()]);
  const Upsell = ui?.AgentLimitUpsell;
  const [data, linked] = await Promise.all([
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
  ]);
  // The setup guide shows until the first event, and points at the key onboarding made.
  const hasApiKey = !data.hasTelemetry && (await hasUsableApiKey(project.id));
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
      needsYou={(cards) => {
        const cap = cards.limit.allowed ? cards.limit.warning?.cap : cards.limit.cap;
        return (
          <NeedsYouWidget
            projectId={project.id}
            initial={cards}
            upsell={
              Upsell && cap ? (
                <Upsell cap={cap} refused={!cards.limit.allowed} organizationId={organization.id} />
              ) : null
            }
          />
        );
      }}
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

/** The signed-in member's cards, with the `agents` flag on for them; undefined otherwise. */
async function needsYouLoader(projectId: string, now: Date): Promise<NeedsYouLoader | undefined> {
  const scope = await findProjectScope(projectId);
  if (!scope) return undefined;
  const actor = scope.user.externalId;
  const on = await agentsEnabled({
    projectId: scope.project.id,
    organizationId: scope.organization.id,
    actor,
  }).catch(() => false);
  if (!on) return undefined;
  return async () => {
    const [listed, limit] = await Promise.all([
      memberCards(createDrizzleCardStore(getDb()), projectId, actor, now),
      checkAgentBudget({ organizationId: scope.organization.id, userId: actor }),
    ]);
    return { cards: listed.cards.map(cardDto), settings: listed.settings, limit };
  };
}
