"use client";

import { Page, PageHeader } from "@ratel/design-system/page-header";
import { SideNav } from "@ratel/design-system/side-nav";
import { isCurrentTab } from "@ratel/design-system/tab-model";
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
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import type { SettingsIcon, SettingsSection } from "@/lib/console/settings/tabs";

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
 * The Settings pages' shell with `githubRepositories` on: the sections as a vertical list on the
 * left, and one bordered panel on the right whose header names the current section (its icon,
 * title and one line) over the page. Rendered by the settings layouts, so a switch keeps the list.
 */
export function SettingsShell({
  sections,
  label,
  children,
}: {
  sections: readonly SettingsSection[];
  /** Names the section list for assistive tech: "Project settings". */
  label: string;
  children: ReactNode;
}) {
  const pathname = usePathname() ?? "";
  const current = sections.find((section) => isCurrentTab(section.href, pathname, section.exact));
  const CurrentIcon = current ? ICONS[current.icon] : null;
  return (
    <Page>
      <PageHeader title="Settings" />
      <div className="flex w-full max-w-[90rem] flex-col gap-6 px-6 py-8 lg:flex-row lg:gap-8 lg:px-8">
        <SideNav
          label={label}
          className="lg:w-56 lg:shrink-0"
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
        <section
          aria-labelledby={current ? "settings-panel-title" : undefined}
          className="min-w-0 flex-1 rounded-lg border border-line bg-raised p-6"
        >
          {current && CurrentIcon ? (
            <header className="mb-6 border-b border-line pb-5">
              <div className="flex items-center gap-3">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-line-strong bg-app text-fg-muted">
                  <CurrentIcon aria-hidden className="size-4" strokeWidth={1.5} />
                </span>
                <h2 id="settings-panel-title" className="text-lg font-semibold text-fg">
                  {current.label}
                </h2>
              </div>
              <p className="mt-2 text-sm text-fg-muted">{current.description}</p>
            </header>
          ) : null}
          {/* The page's own body: the panel owns the padding and the width, and one line of help. */}
          <div className="[&_[data-help-extra]]:hidden *:data-[slot=page-body]:max-w-none *:data-[slot=page-body]:p-0 lg:*:data-[slot=page-body]:p-0">
            {children}
          </div>
        </section>
      </div>
    </Page>
  );
}
