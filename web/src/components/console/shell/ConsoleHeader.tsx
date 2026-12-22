"use client";

import { PageHeader, type PageHeaderProps } from "@ratel/design-system/page-header";
import { type NavCrumb, resolveCrumbs } from "@/lib/console/crumbs";
import { useConsoleLocation } from "./console-location";

/**
 * A console page's header, drawn by the page (or by the layout of the pages that share it) outside
 * its Suspense boundaries, so it is in the page's static shell and shows on the click, before any
 * read. Its crumbs come from the crumb helpers without a project id (`alertsCrumbs()`) and are
 * linked here from the address the shell has, so they need no skeleton. A part of the header that
 * is data (an alert's name, its actions) is a small Suspense of its own in that slot.
 */
export function ConsoleHeader({
  crumbs,
  ...header
}: Omit<PageHeaderProps, "crumbs"> & { crumbs?: readonly NavCrumb[] }) {
  const { projectId, search } = useConsoleLocation();
  return (
    <PageHeader
      {...header}
      crumbs={crumbs ? resolveCrumbs(crumbs, projectId, search) : undefined}
    />
  );
}
