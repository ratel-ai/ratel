import { notFound } from "next/navigation";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { SlackAppSettings } from "@/components/console/slack/SlackAppSettings";
import { APP_NAME } from "@/lib/platform/app-config";
import { isDbConfigured } from "@/lib/platform/db/client";
import { featureEnabled } from "@/lib/platform/experimental-features";
import { secretBoxConfigured } from "@/lib/platform/secret-box";
import {
  slackInteractionsUrl,
  slackLinkRedirectUrl,
  slackManifestUrl,
  slackRedirectUrl,
} from "@/lib/views/slack/app";
import { slackAppAdmin } from "@/lib/views/slack/app-actions";
import { savedClientId } from "@/lib/views/slack/store";
import { slackAppAccess } from "./access";

export const dynamic = "force-dynamic";
export const metadata = { title: "Slack" };

/** The organization's Slack app, for its admins; a 404 for everyone else. */
export default async function OrganizationSlackPage({
  params,
}: {
  params: Promise<{ orgSlug: string }>;
}) {
  if (!isDbConfigured())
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
      agentUrls={
        agents
          ? { linkRedirectUrl: slackLinkRedirectUrl(), interactionsUrl: slackInteractionsUrl() }
          : null
      }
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
