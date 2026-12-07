"use client";

import { useEffect } from "react";
import {
  isStaleBuildError,
  recoverFromStaleBuild,
  unknownActionError,
} from "@/lib/console/stale-build";

/**
 * RC-526: reloads the page once when a tab from an older deploy fails outside an error boundary:
 * an unhandled server action or `import()` rejection, a failed chunk script, or a server action
 * response that says the action is unknown (also when a component catches that error and shows
 * its own message). Mounted once, in the root layout. Errors that an error boundary catches go
 * through `useStaleBuildRecovery`.
 */
export function StaleBuildRecovery() {
  useEffect(() => {
    const recover = (error: unknown, event: Event) => {
      // preventDefault keeps a stale build out of the console and the exception reports.
      if (recoverFromStaleBuild(error, "unhandled")) event.preventDefault();
    };
    const onError = (event: ErrorEvent) => recover(event.error, event);
    const onRejection = (event: PromiseRejectionEvent) => recover(event.reason, event);
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    // The router calls the global fetch for each server action: read the answer, change nothing.
    const originalFetch = window.fetch;
    const observedFetch: typeof fetch = async (input, init) => {
      const response = await originalFetch(input, init);
      const stale = unknownActionError(new Headers(init?.headers), response.headers);
      if (stale) recoverFromStaleBuild(stale, "caught");
      return response;
    };
    window.fetch = observedFetch;
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
      if (window.fetch === observedFetch) window.fetch = originalFetch;
    };
  }, []);
  return null;
}

/**
 * For an error boundary: reloads the page once when the caught error is a stale build. Returns
 * true for a stale build, so the boundary shows the reload message and does not report an exception.
 */
export function useStaleBuildRecovery(error: unknown): boolean {
  const stale = isStaleBuildError(error);
  useEffect(() => {
    if (stale) recoverFromStaleBuild(error, "boundary");
  }, [error, stale]);
  return stale;
}
