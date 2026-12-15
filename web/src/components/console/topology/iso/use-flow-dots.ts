"use client";

import { type RefObject, useEffect, useRef } from "react";
import { pointAt, type SceneEdge } from "@/lib/views/project-entities/iso-layout";

/** How fast a dot travels, in px a second. */
const SPEED = 70;

/**
 * Moves the map's dots along their lines, caller to callee, in one animation frame loop for the
 * whole map. Each dot is a `<circle data-dot="<edge index>:<slot>:<of>">` under `root`. The loop
 * runs only while `active` is true, the map is on the screen and the tab is visible, and goes on
 * from where it stopped. The caller passes `active` false under reduced motion and while the
 * reader drags or zooms.
 */
export function useFlowDots(
  root: RefObject<SVGGElement | null>,
  edges: readonly SceneEdge[],
  {
    drawn,
    active,
  }: {
    /** The dots are in the markup: false under reduced motion, and before the first paint. */
    drawn: boolean;
    active: boolean;
  },
): void {
  const activeNow = useRef(active);
  const wakeRef = useRef<() => void>(() => {});
  useEffect(() => {
    const group = root.current;
    if (!group || !drawn) return;
    const dots = [...group.querySelectorAll<SVGCircleElement>("circle[data-dot]")].map((el) => {
      const [edge = 0, slot = 0, of = 1] = (el.dataset.dot ?? "").split(":").map(Number);
      return { el, edge: edges[edge], phase: slot / (of || 1) };
    });
    let onScreen = true;
    let frame = 0;
    let last: number | null = null;
    let seconds = 0;
    const running = () => activeNow.current && onScreen && !document.hidden && dots.length > 0;
    const draw = (now: number) => {
      frame = 0;
      seconds += last === null ? 0 : Math.min(0.1, (now - last) / 1000);
      last = now;
      for (const dot of dots) {
        if (!dot.edge || dot.edge.length === 0) continue;
        const u = ((seconds * SPEED) / dot.edge.length + dot.phase) % 1;
        const at = pointAt(dot.edge, u * dot.edge.length);
        dot.el.setAttribute("cx", at.x.toFixed(1));
        dot.el.setAttribute("cy", at.y.toFixed(1));
        dot.el.setAttribute("opacity", (Math.min(1, u * 8, (1 - u) * 8) * 0.9).toFixed(2));
      }
      wake();
    };
    const wake = () => {
      if (running()) {
        if (frame === 0) frame = requestAnimationFrame(draw);
        return;
      }
      if (frame !== 0) cancelAnimationFrame(frame);
      frame = 0;
      last = null;
    };
    wakeRef.current = wake;
    const observer =
      typeof IntersectionObserver === "function"
        ? new IntersectionObserver(([entry]) => {
            onScreen = entry?.isIntersecting ?? true;
            wake();
          })
        : null;
    const svg = group.ownerSVGElement;
    if (observer && svg) observer.observe(svg);
    document.addEventListener("visibilitychange", wake);
    wake();
    return () => {
      if (frame !== 0) cancelAnimationFrame(frame);
      wakeRef.current = () => {};
      observer?.disconnect();
      document.removeEventListener("visibilitychange", wake);
    };
  }, [root, edges, drawn]);
  useEffect(() => {
    activeNow.current = active;
    wakeRef.current();
  }, [active]);
}
