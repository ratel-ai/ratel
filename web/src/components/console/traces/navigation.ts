"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  createContext,
  createElement,
  type ReactNode,
  type RefObject,
  type TransitionStartFunction,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useTransition,
} from "react";

/**
 * A new query string, or how to make one from the newest one asked for. The
 * function form builds on a navigation still loading, not on the page still
 * showing, so two quick changes both land.
 */
export type SearchUpdate = string | ((current: string) => string);

/**
 * Every filter, window and zoom change on a Traces page is a new query string
 * (DESIGN.md, Everything is a URL). Navigations run in one transition so the
 * page can hold its current render, dimmed, while the next one loads instead
 * of flashing a skeleton (data-viz: refetch keeps the frame).
 */
export function useTraceNavigation() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const shared = useContext(SharedNavigation);
  const [ownPending, ownStart] = useTransition();
  const pending = shared ? shared.pending : ownPending;
  const startTransition = shared ? shared.startTransition : ownStart;
  const search = searchParams.toString() ? `?${searchParams.toString()}` : "";
  // The query the newest navigation asked for. While one loads, the page
  // still shows the old query: a chip removed a moment ago must not come back
  // because the next change started from what is on screen.
  const ownRequested = useRef<string | null>(null);
  const requested = shared ? shared.requested : ownRequested;
  useEffect(() => {
    if (!pending) requested.current = search;
  }, [pending, search, requested]);

  const go = useCallback(
    (next: SearchUpdate, options: { replace?: boolean } = {}) => {
      // Set by the effect above on mount, before any control can call this.
      const nextSearch = typeof next === "function" ? next(requested.current ?? "") : next;
      requested.current = nextSearch;
      const href = `${pathname}${nextSearch}`;
      startTransition(() => {
        if (options.replace) router.replace(href, { scroll: false });
        else router.push(href, { scroll: false });
      });
    },
    [pathname, router, requested, startTransition],
  );

  /** Read the page again where it stands (a "Try again" after a read failed). */
  const refresh = useCallback(() => {
    startTransition(() => router.refresh());
  }, [router, startTransition]);

  /** View state the server doesn't read (a column, the compare pick): no round trip. */
  const replaceView = useCallback(
    (nextSearch: string) => {
      window.history.replaceState(null, "", `${pathname}${nextSearch}`);
    },
    [pathname],
  );

  return { pathname, search, pending, go, refresh, replaceView };
}

type SharedNavigationState = {
  pending: boolean;
  startTransition: TransitionStartFunction;
  requested: RefObject<string | null>;
};

const SharedNavigation = createContext<SharedNavigationState | null>(null);

/**
 * One navigation for a whole Traces page: the time range picker in the page's header and the
 * filters in its body share the transition and the newest query asked for, so a change from the
 * header dims the body as one from the body does, and two quick changes from either both land.
 * Without it each `useTraceNavigation` keeps its own.
 */
export function TraceNavigationProvider({ children }: { children: ReactNode }) {
  const [pending, startTransition] = useTransition();
  const requested = useRef<string | null>(null);
  const value = useMemo(() => ({ pending, startTransition, requested }), [pending]);
  return createElement(SharedNavigation.Provider, { value }, children);
}
