"use client";

import { PageHeader, type PageHeaderProps } from "@ratel/design-system/page-header";
import type { ReactNode } from "react";
import { type NavCrumb, resolveCrumbs } from "@/lib/console/crumbs";
import { useConsoleLocation } from "./console-location";

/**
 * A console page's header, drawn by the page (or by the layout of the pages that share it) outside
 * its Suspense boundaries, so it is in the page's static shell and shows on the click, before any
 * read. Its crumbs come from the crumb helpers without a project id (`alertsCrumbs()`) and are
 * linked here from the address the shell has, so they need no skeleton. A part of the header that
 * is data (an alert's name, its actions) is a small Suspense of its own in that slot; a last crumb
 * that is data (an incident's alert) is `dataCrumb`, drawn as plain crumb text around what it holds.
 */
export function ConsoleHeader({
  crumbs,
  dataCrumb,
  ...header
}: Omit<PageHeaderProps, "crumbs"> & {
  crumbs?: readonly NavCrumb[];
  /** A crumb after `crumbs` whose words are data: a small Suspense, its fallback a placeholder. */
  dataCrumb?: ReactNode;
}) {
  const { projectId, search } = useConsoleLocation();
  const trail = [
    ...(crumbs ? resolveCrumbs(crumbs, projectId, search) : []),
    ...(dataCrumb ? [{ label: dataCrumb }] : []),
  ];
  return <PageHeader {...header} crumbs={trail.length > 0 ? trail : undefined} />;
}
