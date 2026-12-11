"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { firstDataArrivedAction } from "@/app/(console)/project/[projectId]/setup-actions";

/** How often a wait asks whether the first data is in: under the ~5 s a person waits. */
export const FIRST_DATA_POLL_MS = 2_500;

/**
 * Asks every few seconds whether the project's first data is in, and reads the page again once it
 * is: the setup guide's wait and the onboarding's traces step. A small read, not the page; it
 * pauses while the tab is hidden and stops when `enabled` turns false.
 */
export function useFirstDataPoll(projectId: string, enabled = true) {
  const router = useRouter();
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      if (stopped) return;
      if (document.visibilityState === "visible") {
        const { arrived } = await firstDataArrivedAction(projectId).catch(() => ({
          arrived: false,
        }));
        if (arrived && !stopped) {
          router.refresh();
          return;
        }
      }
      if (!stopped) timer = setTimeout(tick, FIRST_DATA_POLL_MS);
    };
    timer = setTimeout(tick, FIRST_DATA_POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [projectId, enabled, router]);
}
