import { AgentCardChannel } from "@/components/console/agent/AgentCardChannel";
import { SlackDestinations } from "@/components/console/alerts/SlackDestinations";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { agentsEnabled } from "@/lib/agents/gate";
import { createDrizzleSlackCardStore } from "@/lib/agents/slack/store";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { organizationSettingsRoot } from "@/lib/console/settings/tabs";
import { getDb } from "@/lib/platform/db/client";
import { secretBoxConfigured } from "@/lib/platform/secret-box";
import { getSessionContext } from "@/lib/platform/session";
import { listDestinations } from "@/lib/views/alerts/destinations";
import { slackAppStatus } from "@/lib/views/slack/app";
import { installNotice } from "@/lib/views/slack/notice";
import { getSlackConnection } from "@/lib/views/slack/store";
import { resolveAlertsPage } from "../../alerts/context";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "Notifications" };

/** Where the project's alerts are sent. */
export default async function NotificationsPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const page = await resolveAlertsPage((await params).projectId);
  if (!page)
    return (
      <DatabaseUnavailable title="Settings">
        Notifications become available once setup finishes.
      </DatabaseUnavailable>
    );
  const [{ organization, role }, destinations, app, connection, query, session] = await Promise.all(
    [
      requireProjectScope(page.projectId),
      listDestinations(page.projectId),
      slackAppStatus(page.organizationId),
      getSlackConnection(page.organizationId),
      searchParams,
      getSessionContext(),
    ],
  );
  const agentsOn =
    session !== null &&
    (await agentsEnabled({
      projectId: page.projectId,
      organizationId: page.organizationId,
      actor: session.user.externalId,
    }).catch(() => false));
  const cardChannel =
    agentsOn && connection && !connection.lost
      ? await createDrizzleSlackCardStore(getDb()).channel(page.projectId)
      : undefined;
  return (
    <SlackDestinations
      projectId={page.projectId}
      destinations={destinations}
      canStore={secretBoxConfigured()}
      slack={{
        configured: app.kind === "edition" ? app.available : app.clientId !== null,
        editionOwned: app.kind === "edition",
        connection,
        isAdmin: role === "admin",
        settingsHref: `${organizationSettingsRoot(organization.slug)}/slack`,
      }}
      notice={installNotice(query)}
      cardsChannel={
        cardChannel === undefined ? null : (
          <AgentCardChannel
            projectId={page.projectId}
            channel={cardChannel}
            isAdmin={role === "admin"}
          />
        )
      }
    />
  );
}
