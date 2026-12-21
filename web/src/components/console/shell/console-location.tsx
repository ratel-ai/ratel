"use client";

import { useSearchParams } from "next/navigation";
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

const Location = createContext<Omit<ConsoleLocation, "search">>({});
/**
 * The query, in a context of its own that the shell provides around the page only
 * (`ConsoleSearchProvider`): a change of query (a filter, Explore's panels, a `replaceState`)
 * re-renders what reads it, not the rail, the command menu or the shell's providers.
 */
const Search = createContext<string | undefined>(undefined);

export function ConsoleLocationProvider({
  pathname,
  projectId,
  search,
  children,
}: {
  pathname: string;
  projectId: string | undefined;
  /** The query for a test; the shell gives it through `ConsoleSearchProvider` instead. */
  search?: string;
  children: ReactNode;
}) {
  const value = useMemo(() => ({ pathname, projectId }), [pathname, projectId]);
  return (
    <Location value={value}>
      {search === undefined ? children : <Search value={search}>{children}</Search>}
    </Location>
  );
}

/** Around the page, in the shell: the address's query, for the crumbs and tabs that carry it. */
export function ConsoleSearchProvider({ children }: { children: ReactNode }) {
  const query = useSearchParams()?.toString() ?? "";
  return <Search value={query ? `?${query}` : ""}>{children}</Search>;
}

export function useConsoleLocation(): ConsoleLocation {
  const location = useContext(Location);
  const search = useContext(Search);
  return useMemo(() => ({ ...location, search }), [location, search]);
}
