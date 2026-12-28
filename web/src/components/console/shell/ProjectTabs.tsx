"use client";

import { TabNav, TabNavSkeleton } from "@ratel/design-system/tabs";
import { projectRoot } from "@/lib/console/navigation";
import { useConsoleLocation } from "./console-location";

/** One tab of a project page: its label and its path under the project ("/catalogs/tools"). */
export type ProjectTab = { label: string; path: string; exact?: boolean };

/**
 * A page header's tabs, drawn by the page outside its Suspense. The links need the project, which
 * the shell has (`useConsoleLocation`), so they draw at once in the browser; outside the shell (the
 * page's prerender, a test) the same row draws with `active` selected, not yet links.
 */
export function ProjectTabs({
  label,
  tabs,
  active,
}: {
  label: string;
  tabs: readonly ProjectTab[];
  /** The tab of this page, selected before the links can draw. */
  active: number;
}) {
  const { projectId } = useConsoleLocation();
  if (!projectId)
    return <TabNavSkeleton label={label} labels={tabs.map((tab) => tab.label)} active={active} />;
  const root = projectRoot(projectId);
  return (
    <TabNav
      label={label}
      tabs={tabs.map(({ label: text, path, exact }) => ({
        label: text,
        href: `${root}${path}`,
        ...(exact ? { exact } : {}),
      }))}
    />
  );
}
