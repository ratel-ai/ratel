import { type ReactNode, Suspense } from "react";
import { SettingsFrame, SettingsFrameSkeleton } from "@/components/console/settings/SettingsFrame";
import { composition } from "@/lib/composition";
import { requireOrganizationScope } from "@/lib/console/scope/organization-scope";
import {
  ORGANIZATION_SETTINGS_TAB_LABELS,
  organizationSettingsTabsFor,
} from "@/lib/console/settings/organization-tabs";
import { isDbConfigured } from "@/lib/platform/db/client";
import { slackAppAdmin } from "@/lib/views/slack/app-actions";
import { slackAppAccess } from "./slack/access";

/**
 * Organization settings share one header and its URL tabs: General for everyone, Slack for the
 * admins who configure the organization's Slack app, Danger zone for the admins who can use it,
 * where the edition has that page. Without a database the page says so on its own.
 *
 * Synchronous, so a click into Settings draws the real header at once (General, not yet a link)
 * while the frame checks the reader's role; Slack and Danger zone join the tabs once it knows.
 */
export default function OrganizationSettingsLayout(
  props: Parameters<typeof OrganizationSettingsFrame>[0],
) {
  if (!isDbConfigured()) return props.children;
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
  const [{ orgSlug }, ui] = await Promise.all([params, composition.ui?.()]);
  const { organization, role } = await requireOrganizationScope(orgSlug);
  const tabs = organizationSettingsTabsFor(organization.slug, {
    role,
    hasDangerPage: Boolean(ui?.OrganizationDangerSettings),
    slackApp: (await slackAppAdmin(organization.slug, slackAppAccess)) !== null,
  });
  return (
    <SettingsFrame label="Organization settings" tabs={tabs}>
      {children}
    </SettingsFrame>
  );
}
