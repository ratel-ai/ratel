import type { ReactNode } from "react";
import { SettingsChrome } from "@/components/console/settings/SettingsChrome";
import { getConfig } from "@/config";
import { composition } from "@/lib/composition";
import { requireOrganizationScope } from "@/lib/console/scope/organization-scope";
import { OSS_EDITION } from "@/lib/console/settings/models";
import { organizationSettingsTabsFor } from "@/lib/console/settings/organization-tabs";
import { isDbConfigured } from "@/lib/platform/db/client";
import { featureEnabled } from "@/lib/platform/experimental-features";
import { slackAppAdmin } from "@/lib/views/slack/app-actions";
import { slackAppAccess } from "./slack/access";

/**
 * Organization settings share one frame (the shell with `githubRepositories` on, else the header
 * and its URL tabs): General for everyone, Models in the open-source edition, Slack for the
 * admins who configure the organization's Slack app, Ratel Cloud outside the Cloud composition, Danger zone for the admins who can use it, where the edition has that page. Without a database the page says so
 * on its own.
 */
export default async function OrganizationSettingsLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ orgSlug: string }>;
}) {
  if (!isDbConfigured()) return children;
  const [{ orgSlug }, ui] = await Promise.all([params, composition.ui?.()]);
  const { organization, role } = await requireOrganizationScope(orgSlug);
  const [slackApp, shell] = await Promise.all([
    slackAppAdmin(organization.slug, slackAppAccess),
    featureEnabled("githubRepositories", { organizationId: organization.id }),
  ]);
  const sections = organizationSettingsTabsFor(organization.slug, {
    role,
    hasDangerPage: Boolean(ui?.OrganizationDangerSettings),
    hasModelsPage: composition.edition === OSS_EDITION,
    slackApp: slackApp !== null,
    ratelCloud: getConfig().app.composition !== "cloud",
  });
  return (
    <SettingsChrome shell={shell} label="Organization settings" sections={sections}>
      {children}
    </SettingsChrome>
  );
}
