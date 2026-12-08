import { type ReactNode, Suspense } from "react";
import { SettingsChrome } from "@/components/console/settings/SettingsChrome";
import { SettingsFrameSkeleton } from "@/components/console/settings/SettingsFrame";
import { getConfig } from "@/config";
import { composition, OSS_EDITION } from "@/lib/composition";
import { requireOrganizationScope } from "@/lib/console/scope/organization-scope";
import {
  ORGANIZATION_SETTINGS_TAB_LABELS,
  organizationSettingsTabsFor,
} from "@/lib/console/settings/organization-tabs";
import { dbConfigured } from "@/lib/platform/db/request";
import { featureEnabled } from "@/lib/platform/experimental-features";
import { slackAppAdmin } from "@/lib/views/slack/app-actions";
import { slackAppAccess } from "./slack/access";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/**
 * Organization settings share one frame (the shell with `githubRepositories` on, else the header
 * and its URL tabs): General for everyone, Models in the open-source edition, Slack for the
 * admins who configure the organization's Slack app, Ratel Cloud outside the Cloud composition, Danger zone for the admins who can use it, where the edition has that page. Without a database the page says so
 * on its own.
 *
 * Synchronous, so a click into Settings draws the real header at once (General, not yet a link)
 * while the frame checks the database at request time and the reader's role; Slack, Ratel Cloud
 * and Danger zone join the tabs once it knows.
 */
export default function OrganizationSettingsLayout(
  props: Parameters<typeof OrganizationSettingsFrame>[0],
) {
  return (
    <Suspense
      fallback={
        <SettingsFrameSkeleton
          labels={ORGANIZATION_SETTINGS_TAB_LABELS}
          label="Organization settings"
        />
      }
    >
      <OrganizationSettingsFrame {...props} />
    </Suspense>
  );
}

async function OrganizationSettingsFrame({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ orgSlug: string }>;
}) {
  if (!(await dbConfigured())) return children;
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
