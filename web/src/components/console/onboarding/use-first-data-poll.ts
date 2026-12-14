"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { firstDataArrivedAction } from "@/app/(console)/project/[projectId]/setup-actions";

/** How often a wait asks whether the first data is in: under the ~5 s a person waits. */
export const FIRST_DATA_POLL_MS = 2_500;

/**
 * Asks `changed` every few seconds and reads the page again once it answers true. A small read,
 * not the page; it pauses while the tab is hidden and stops when `enabled` turns false.
 */
export function usePollRefresh(changed: () => Promise<boolean>, enabled = true) {
  const router = useRouter();
  const check = useRef(changed);
  check.current = changed;
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      if (stopped) return;
      if (document.visibilityState === "visible") {
        const yes = await check.current().catch(() => false);
        if (yes && !stopped) {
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
  }, [enabled, router]);
}

/**
 * Waits for the project's first data: the setup guide's wait and the onboarding's traces step.
 */
export function useFirstDataPoll(projectId: string, enabled = true) {
  usePollRefresh(async () => (await firstDataArrivedAction(projectId)).arrived, enabled);
}
