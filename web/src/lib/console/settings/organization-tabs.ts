import {
  organizationSettingsRoot,
  organizationSettingsTabs,
  type SettingsSection,
} from "@/lib/console/settings/tabs";
import type { OrgRole } from "@/lib/contracts/session";

/**
 * The organization settings tabs for this reader. Upstream's layout passes `danger: isAdmin`;
 * the Danger zone page is the edition's here, so the tab also needs the edition to have it. Slack
 * shows to those who may configure the organization's app (`slackAppAdmin`). Ratel Cloud shows to
 * everyone outside the Cloud composition: the connection of this install to Ratel Cloud, read-only.
 */
export function organizationSettingsTabsFor(
  slug: string,
  reader: { role: OrgRole; hasDangerPage: boolean; slackApp: boolean; ratelCloud?: boolean },
): SettingsSection[] {
  const [general, ...rest] = organizationSettingsTabs(slug, {
    danger: reader.hasDangerPage && reader.role === "admin",
  });
  const slack: SettingsSection = {
    href: `${organizationSettingsRoot(slug)}/slack`,
    label: "Slack",
    icon: "slack",
    description: "The Slack app that sends your organization's alerts.",
  };
  const ratelCloud: SettingsSection = {
    href: `${organizationSettingsRoot(slug)}/ratel-cloud`,
    label: "Ratel Cloud",
    icon: "cloud",
    description: "The connection of this install to Ratel Cloud, and what leaves the install.",
  };
  return [
    general,
    ...(reader.slackApp ? [slack] : []),
    ...(reader.ratelCloud ? [ratelCloud] : []),
    ...rest,
  ];
}

/**
 * The tabs every reader gets (General), as the settings layout draws them before it knows the
 * reader's role: Slack and Danger zone join them once it does.
 */
export const ORGANIZATION_SETTINGS_TAB_LABELS = organizationSettingsTabs("", { danger: false }).map(
  (tab) => tab.label,
);
