"use client";

import { createContext, type ReactNode, useContext, useMemo } from "react";

/**
 * Where the reader is in the console, from the address the shell already has (`AppFrame` reads
 * `usePathname()`). A page's header reads it to link its crumbs at once: the shell stays mounted
 * across navigations, so the value is there as the page draws, and reading a context never
 * suspends (`useParams` would, under Cache Components, on a route with a dynamic segment).
 *
 * Outside the shell (a page's prerender, a test) it is empty: the crumbs read as plain text and a
 * settings panel names no section until the shell is there. `usePathname()` in a page or layout
 * would suspend in the prerender instead (Next's docs, `use-pathname`, Cache Components).
 */
export type ConsoleLocation = {
  pathname?: string;
  projectId?: string;
  /** The address's query string, with its `?` (empty without one): a crumb back to a filtered list. */
  search?: string;
};

const Location = createContext<ConsoleLocation>({});

export function ConsoleLocationProvider({
  pathname,
  projectId,
  search,
  children,
}: {
  pathname: string;
  projectId: string | undefined;
  search?: string;
  children: ReactNode;
}) {
  const value = useMemo(() => ({ pathname, projectId, search }), [pathname, projectId, search]);
  return <Location value={value}>{children}</Location>;
}

export function useConsoleLocation(): ConsoleLocation {
  return useContext(Location);
}
