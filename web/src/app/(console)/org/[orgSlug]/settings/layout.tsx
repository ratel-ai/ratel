import { type ReactNode, Suspense } from "react";
import { SettingsFrameSkeleton } from "@/components/console/settings/SettingsFrame";
import { SettingsShell } from "@/components/console/settings/SettingsShell";
import { getConfig } from "@/config";
import { composition, OSS_EDITION } from "@/lib/composition";
import { requireOrganizationScope } from "@/lib/console/scope/organization-scope";
import {
  ORGANIZATION_SETTINGS_TAB_LABELS,
  organizationSettingsTabsFor,
} from "@/lib/console/settings/organization-tabs";
import { dbConfigured } from "@/lib/platform/db/request";
import { slackAppAdmin } from "@/lib/views/slack/app-actions";
import { slackAppAccess } from "./slack/access";

/**
 * Organization settings share one frame (the shell: a section list and a panel): General for everyone, Models in the open-source edition, Slack for the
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
  const slackApp = await slackAppAdmin(organization.slug, slackAppAccess);
  const sections = organizationSettingsTabsFor(organization.slug, {
    role,
    hasDangerPage: Boolean(ui?.OrganizationDangerSettings),
    hasModelsPage: composition.edition === OSS_EDITION,
    slackApp: slackApp !== null,
    ratelCloud: getConfig().app.composition !== "cloud",
  });
  return (
    <SettingsShell label="Organization settings" sections={sections}>
      {children}
    </SettingsShell>
  );
}
