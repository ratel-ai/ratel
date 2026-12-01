import {
  organizationSettingsRoot,
  organizationSettingsTabs,
  type SettingsSection,
} from "@/lib/console/settings/tabs";
import type { OrgRole } from "@/lib/contracts/session";

/**
 * The organization settings tabs for this reader. Upstream's layout passes `danger: isAdmin`;
 * the Danger zone page is the edition's here, so the tab also needs the edition to have it. Slack
 * shows to those who may configure the organization's app (`slackAppAdmin`).
 */
export function organizationSettingsTabsFor(
  slug: string,
  reader: { role: OrgRole; hasDangerPage: boolean; slackApp: boolean },
): SettingsSection[] {
  const [general, ...rest] = organizationSettingsTabs(slug, {
    danger: reader.hasDangerPage && reader.role === "admin",
  });
  if (!reader.slackApp) return [general, ...rest];
  const slack: SettingsSection = {
    href: `${organizationSettingsRoot(slug)}/slack`,
    label: "Slack",
    icon: "slack",
    description: "The Slack app that sends your organization's alerts.",
  };
  return [general, slack, ...rest];
}
