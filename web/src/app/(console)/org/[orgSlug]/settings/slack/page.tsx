import { notFound } from "next/navigation";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { SlackAppSettings } from "@/components/console/slack/SlackAppSettings";
import { APP_NAME } from "@/lib/platform/app-config";
import { dbConfigured } from "@/lib/platform/db/request";
import { featureEnabled } from "@/lib/platform/experimental-features";
import { secretBoxConfigured } from "@/lib/platform/secret-box";
import { slackAgentAppSetup, slackManifestUrl, slackRedirectUrl } from "@/lib/views/slack/app";
import { slackAppAdmin } from "@/lib/views/slack/app-actions";
import { savedClientId } from "@/lib/views/slack/store";
import { slackAppAccess } from "./access";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "Slack" };

/** The organization's Slack app, for its admins; a 404 for everyone else. */
export default async function OrganizationSlackPage({
  params,
}: {
  params: Promise<{ orgSlug: string }>;
}) {
  if (!(await dbConfigured()))
    return (
      <DatabaseUnavailable title="Settings">
        Slack becomes available once setup finishes.
      </DatabaseUnavailable>
    );
  const { orgSlug } = await params;
  const admin = await slackAppAdmin(orgSlug, slackAppAccess);
  if (!admin) notFound();
  // The agents' buttons, DMs and Sign in with Slack: only with their flag on.
  const agents = await slackAppAccess.agents(admin).catch(() => false);
  return (
    <SlackAppSettings
      orgSlug={orgSlug}
      clientId={await savedClientId(admin.organizationId)}
      redirectUrl={slackRedirectUrl()}
      agentSetup={agents ? slackAgentAppSetup() : null}
      manifestUrl={slackManifestUrl(APP_NAME, {
        agents,
        directMessages: await featureEnabled("githubRepositories", {
          organizationId: admin.organizationId,
        }),
      })}
      canStore={secretBoxConfigured()}
    />
  );
}
