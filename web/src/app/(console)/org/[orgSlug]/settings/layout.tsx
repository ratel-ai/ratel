import { Page } from "@ratel/design-system/page-header";
import { type ReactNode, Suspense } from "react";
import {
  SETTINGS_TITLE,
  SettingsFrame,
  SettingsNavSkeleton,
} from "@/components/console/settings/SettingsFrame";
import { SettingsNav, SettingsPanelHeading } from "@/components/console/settings/SettingsShell";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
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

/** Every section an organization's settings can have: the panel names the current one. */
const ALL_SECTIONS = organizationSettingsTabsFor("", {
  role: "admin",
  hasDangerPage: true,
  hasModelsPage: true,
  slackApp: true,
  ratelCloud: true,
});

/**
 * Organization settings share one frame (a section list and a panel): General for everyone,
 * Models in the open-source edition, Slack for the admins who configure the organization's Slack
 * app, Ratel Cloud outside the Cloud composition, Danger zone for the admins who can use it, where
 * the edition has that page. The layout draws the header and the frame at once; only the section
 * list waits, in its own Suspense, on the reader's role. The page renders in the panel without
 * waiting on it. Without a database the page says so in the panel.
 */
export default function OrganizationSettingsLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ orgSlug: string }>;
}) {
  return (
    <Page>
      <ConsoleHeader title={SETTINGS_TITLE} />
      <SettingsFrame
        nav={
          <Suspense
            fallback={
              <SettingsNavSkeleton
                labels={ORGANIZATION_SETTINGS_TAB_LABELS}
                label="Organization settings"
              />
            }
          >
            {params.then(({ orgSlug }) => (
              <OrganizationSettingsNav orgSlug={orgSlug} />
            ))}
          </Suspense>
        }
        heading={<SettingsPanelHeading sections={ALL_SECTIONS} />}
      >
        {children}
      </SettingsFrame>
    </Page>
  );
}

async function OrganizationSettingsNav({ orgSlug }: { orgSlug: string }) {
  // Without a database there is no reader to ask: the sections every reader gets.
  if (!(await dbConfigured()))
    return (
      <SettingsNav
        label="Organization settings"
        sections={organizationSettingsTabsFor(orgSlug, {
          role: "member",
          hasDangerPage: false,
          slackApp: false,
        })}
      />
    );
  const ui = await composition.ui?.();
  const { organization, role } = await requireOrganizationScope(orgSlug);
  const slackApp = await slackAppAdmin(organization.slug, slackAppAccess);
  const sections = organizationSettingsTabsFor(organization.slug, {
    role,
    hasDangerPage: Boolean(ui?.OrganizationDangerSettings),
    hasModelsPage: composition.edition === OSS_EDITION,
    slackApp: slackApp !== null,
    ratelCloud: getConfig().app.composition !== "cloud",
  });
  return <SettingsNav label="Organization settings" sections={sections} />;
}
