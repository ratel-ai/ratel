"use client";

import { useEffect } from "react";
import { dockLead } from "@/lib/views/agent-widget/minimize";
import { WORK_TARGET } from "./AgentCardMinimize";

/**
 * The dock of the Overview's working area: while the agent works in the background and the member
 * scrolls the area away, the floating agent's pill takes the work over, and gives it back on the
 * way to the top. This hook watches the area (`tray`) and tells the page whether it shows the
 * work (`onScreen`: the pill's rule reads it, and the area is not drawn while it does not). The
 * hand-over starts while the area is still in view, some way under the top bar (`dockLead`), so
 * the member sees the link: the area fades and goes up a little, and the pill, which shows at the
 * same time, takes one beat. On the way back the area comes down into its place as it shows. With
 * reduced motion the area only fades, and the pill takes no beat.
 */

const FADE_MS = 260;

export function useWorkDock(
  tray: HTMLElement | null,
  working: boolean,
  onScreen: ((shown: boolean | null) => void) | undefined,
) {
  useEffect(() => {
    if (!tray || !working || !onScreen) return;
    // Where the area rests on the page decides how early it hands over.
    const lead = dockLead(tray.getBoundingClientRect().top + window.scrollY);
    let shown: boolean | null = null;
    const observer = new IntersectionObserver(
      ([entry]) => {
        const now = (entry?.intersectionRatio ?? 0) >= 1;
        const before = shown;
        shown = now;
        onScreen(now);
        // The first look draws nothing: only a change is a hand-over.
        if (before !== null && before !== now) handOver(tray, !now);
      },
      { threshold: [0, 1], rootMargin: `-${lead}px 0px 0px 0px` },
    );
    observer.observe(tray);
    return () => {
      observer.disconnect();
      onScreen(null);
    };
  }, [tray, working, onScreen]);
}

/** The way between the two, once the page changed: to the pill, or back to the area. */
function handOver(tray: HTMLElement, toPill: boolean) {
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const away = still ? { opacity: 0 } : { opacity: 0, transform: "translateY(-8px)" };
  const here = still ? { opacity: 1 } : { opacity: 1, transform: "translateY(0px)" };
  tray.animate(toPill ? [here, away] : [away, here], { duration: FADE_MS, easing: "ease-out" });
  if (!toPill || still) return;
  document
    .querySelector(`[${WORK_TARGET}]`)
    ?.animate(
      [{ transform: "scale(1)" }, { transform: "scale(1.08)" }, { transform: "scale(1)" }],
      { duration: 320, delay: 140, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
}
