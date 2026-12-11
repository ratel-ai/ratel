import { AgentCardChannel } from "@/components/console/agent/AgentCardChannel";
import { agentsEnabled } from "@/lib/agents/gate";
import { createDrizzleSlackCardStore } from "@/lib/agents/slack/store";
import { slackPanel } from "@/lib/console/onboarding/flow/panels";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { organizationSettingsRoot } from "@/lib/console/settings/tabs";
import { getDb } from "@/lib/platform/db/client";
import { secretBoxConfigured } from "@/lib/platform/secret-box";
import { getSessionContext } from "@/lib/platform/session";
import { slackAppStatus } from "@/lib/views/slack/app";
import { getSlackConnection } from "@/lib/views/slack/store";
import { CardChannelRow } from "./card-channel-row";
import { StepPanelFrame } from "./frame";
import { SlackPanelView } from "./slack-panel";
import type { StepPanelProps } from "./types";

/**
 * The slack step of /onboarding: install the organization's Slack app in place, with the
 * notifications page's Add to Slack route (back to this step), then, when the project has its
 * agent, the channel of its cards (`setCardChannelAction`).
 */
export async function SlackStepPanel({ project, step, panelStyle }: StepPanelProps) {
  const scope = await findProjectScope(project.id);
  if (!scope) return null;
  const projectId = scope.project.id;
  const organizationId = scope.organization.id;
  const [app, connection, session] = await Promise.all([
    slackAppStatus(organizationId),
    getSlackConnection(organizationId),
    getSessionContext(),
  ]);
  const agentsOn =
    session !== null &&
    (await agentsEnabled({ projectId, organizationId, actor: session.user.externalId }).catch(
      () => false,
    ));
  const isAdmin = scope.role === "admin";
  const cardChannel =
    agentsOn && connection && !connection.lost
      ? await createDrizzleSlackCardStore(getDb()).channel(projectId)
      : undefined;
  const view = slackPanel({
    canStore: secretBoxConfigured(),
    configured: app.kind === "edition" ? app.available : app.clientId !== null,
    editionOwned: app.kind === "edition",
    connection,
    isAdmin,
    cardChannel,
  });
  return (
    <StepPanelFrame step={step} description="Let alerts and agents post in your Slack channels.">
      <SlackPanelView
        organizationName={scope.organization.name}
        view={view}
        style={panelStyle}
        projectName={scope.project.name}
        channelPicker={
          view.kind === "connected" && view.cards ? (
            <CardChannelRow
              projectId={projectId}
              channel={view.cards.channel}
              canPick={view.cards.canPick}
            />
          ) : null
        }
        installHref={`/api/integrations/slack/start?${new URLSearchParams({ projectId, returnTo: "onboarding" })}`}
        settingsHref={`${organizationSettingsRoot(scope.organization.slug)}/slack`}
        cards={
          view.kind === "connected" && view.cards ? (
            <AgentCardChannel
              projectId={projectId}
              channel={view.cards.channel}
              isAdmin={view.cards.canPick}
            />
          ) : null
        }
      />
    </StepPanelFrame>
  );
}
