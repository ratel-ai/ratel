"use client";

import { SideNav } from "@ratel/design-system/side-nav";
import {
  Bell,
  Building2,
  Cloud,
  Code,
  Cpu,
  FolderGit2,
  KeyRound,
  type LucideIcon,
  MessageSquare,
  ShieldCheck,
  SlidersHorizontal,
  TriangleAlert,
} from "lucide-react";
import { useConsoleLocation } from "@/components/console/shell/console-location";
import {
  currentSettingsSection,
  type SettingsIcon,
  type SettingsSection,
} from "@/lib/console/settings/tabs";
import { SETTINGS_PANEL_TITLE_ID } from "./SettingsFrame";

const ICONS: Record<SettingsIcon, LucideIcon> = {
  general: SlidersHorizontal,
  "api-keys": KeyRound,
  privacy: ShieldCheck,
  notifications: Bell,
  developer: Code,
  repositories: FolderGit2,
  danger: TriangleAlert,
  organization: Building2,
  slack: MessageSquare,
  cloud: Cloud,
  models: Cpu,
};

/**
 * The reader's settings sections as a vertical list (rendered in `SettingsFrame`'s `nav`, inside
 * the layout's Suspense: the list depends on the reader's flags and role).
 */
export function SettingsNav({
  sections,
  label,
}: {
  sections: readonly SettingsSection[];
  /** Names the section list for assistive tech: "Project settings". */
  label: string;
}) {
  return (
    <SideNav
      label={label}
      items={sections.map((section) => {
        const Icon = ICONS[section.icon];
        return {
          href: section.href,
          label: section.label,
          exact: section.exact,
          icon: <Icon aria-hidden strokeWidth={1.5} />,
        };
      })}
    />
  );
}

/**
 * The panel's heading: the current section's icon, title and one line. It reads the address from
 * the shell, so the layout draws it at once, before it knows the reader's sections: `sections` are
 * all the sections there can be, built without a project (`projectSettingsTabs("")`).
 */
export function SettingsPanelHeading({ sections }: { sections: readonly SettingsSection[] }) {
  const { pathname } = useConsoleLocation();
  const current = pathname ? currentSettingsSection(sections, pathname) : undefined;
  if (!current) return null;
  const CurrentIcon = ICONS[current.icon];
  return (
    <header className="mb-6 border-b border-line pb-5">
      <div className="flex items-center gap-3">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-line-strong bg-app text-fg-muted">
          <CurrentIcon aria-hidden className="size-4" strokeWidth={1.5} />
        </span>
        <h2 id={SETTINGS_PANEL_TITLE_ID} className="text-lg font-semibold text-fg">
          {current.label}
        </h2>
      </div>
      <p className="mt-2 text-sm text-fg-muted">{current.description}</p>
    </header>
  );
}
