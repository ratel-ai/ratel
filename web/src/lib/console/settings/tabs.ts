import type { TabLink } from "@ratel/design-system/tabs";
import { organizationRoot, projectRoot } from "@/lib/console/navigation";

/**
 * The URL tabs of the two Settings pages (DESIGN.md, Everything is a URL).
 * Pure, so the tests can check which tabs a reader gets without a router.
 */

export function projectSettingsRoot(projectId: string): string {
  return `${projectRoot(projectId)}/settings`;
}

export function organizationSettingsRoot(slug: string): string {
  return `${organizationRoot(slug)}/settings`;
}

/** The icon of a settings section, by name: the shell maps it to a lucide icon. */
export type SettingsIcon =
  | "general"
  | "api-keys"
  | "privacy"
  | "notifications"
  | "developer"
  | "repositories"
  | "danger"
  | "organization"
  | "slack"
  | "cloud"
  | "models";

/**
 * A settings section: its URL tab, plus the icon and the one line that the shell shows (the
 * tabbed frame shows only the label). Plain data, so a server layout can pass it to the shell.
 */
export type SettingsSection = TabLink & { label: string; icon: SettingsIcon; description: string };

/**
 * General, API keys, Privacy (PII Redaction, only where the `piiRedaction` switch is on),
 * Notifications (the alert destinations), Developer (SDK events), Repositories (the linked GitHub
 * repositories) and Danger zone.
 */
export function projectSettingsTabs(
  projectId: string,
  options: { privacy?: boolean } = {},
): SettingsSection[] {
  const root = projectSettingsRoot(projectId);
  const repositories: SettingsSection = {
    href: `${root}/repositories`,
    label: "Repositories",
    icon: "repositories",
    description: "Connect GitHub and find the agents in your repositories.",
  };
  const privacy: SettingsSection = {
    href: `${root}/privacy`,
    label: "Privacy",
    icon: "privacy",
    description: "Mask personal data in this project's telemetry before it is stored.",
  };
  return [
    // `exact`: every other tab lives under this path.
    {
      href: root,
      label: "General",
      exact: true,
      icon: "general",
      description: "The project's name, model prices and trace data.",
    },
    {
      href: `${root}/api-keys`,
      label: "API keys",
      icon: "api-keys",
      description: "The keys that send traces and SDK events to this project.",
    },
    ...(options.privacy ? [privacy] : []),
    {
      href: `${root}/notifications`,
      label: "Notifications",
      icon: "notifications",
      description: "Where this project's alerts are sent.",
    },
    {
      href: `${root}/developer`,
      label: "Developer",
      icon: "developer",
      description: "The SDK events that this project receives.",
    },
    repositories,
    {
      href: `${root}/danger`,
      label: "Danger zone",
      icon: "danger",
      description: "Delete this project and its data.",
    },
  ];
}

/** General for everyone; Danger zone only for the admins who can use it. */
export function organizationSettingsTabs(
  slug: string,
  options: { danger: boolean },
): SettingsSection[] {
  const root = organizationSettingsRoot(slug);
  const tabs: SettingsSection[] = [
    {
      href: root,
      label: "General",
      exact: true,
      icon: "organization",
      description: "Your organization's name and address.",
    },
  ];
  if (options.danger)
    tabs.push({
      href: `${root}/danger`,
      label: "Danger zone",
      icon: "danger",
      description: "Delete this organization and its data.",
    });
  return tabs;
}

/** The `/settings` segment right after an `/org/<slug>` or `/project/<id>` root. */
const SETTINGS_ROOT = /^\/(?:org|project)\/[^/?#]*\/settings(?=[/?#]|$)/;

/** A section's path under its settings root ("" for General, "/api-keys"). */
function underSettings(path: string): string | null {
  const root = SETTINGS_ROOT.exec(path);
  if (!root) return null;
  const rest = path.slice(root[0].length).split(/[?#]/)[0] ?? "";
  return rest === "/" ? "" : rest;
}

/**
 * The section the address opens, matched by its path under the settings root, so the sections may
 * be built before the page knows its project or organization (`projectSettingsTabs("")`).
 */
export function currentSettingsSection(
  sections: readonly SettingsSection[],
  pathname: string,
): SettingsSection | undefined {
  const here = underSettings(pathname);
  if (here === null) return undefined;
  return sections.find((section) => {
    const path = underSettings(section.href);
    if (path === null) return false;
    return section.exact ? here === path : here === path || here.startsWith(`${path}/`);
  });
}

export type SearchParamsRecord = Record<string, string | readonly string[] | undefined>;

/**
 * `path` with the given query string, values in order, repeated keys kept. A
 * moved page redirects through this so a shared link keeps its filters.
 */
export function withQuery(path: string, params: SearchParamsRecord): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    for (const item of typeof value === "string" ? [value] : value) query.append(key, item);
  }
  const text = query.toString();
  return text ? `${path}?${text}` : path;
}
