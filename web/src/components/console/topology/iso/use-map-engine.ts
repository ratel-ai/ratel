"use client";

import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";
import type { MapLayout } from "@/lib/views/project-entities/iso/layout";
import type { SystemsMap } from "@/lib/views/project-entities/iso/model";
import { type Attention, MapEngine } from "./map-engine";

/** A map that comes back this soon after it went away was only moved on the page, in ms. */
const SAME_VISIT = 1000;
const left = new Map<string, number>();

/** The engine of the map, and the one loop that runs it: only while something moves and the reader sees it. */
export function useMapEngine({
  root,
  names,
  map,
  layout,
  still,
  mapId,
  focus,
  picked,
  lit,
  card,
}: Attention & {
  root: RefObject<HTMLDivElement | null>;
  names: RefObject<HTMLDivElement | null>;
  map: SystemsMap;
  layout: MapLayout | null;
  /** `prefers-reduced-motion`. */
  still: boolean;
  mapId: string;
  /** The system or the line whose card shows. */
  card: string | null;
}): RefObject<MapEngine | null> {
  const engine = useRef<MapEngine | null>(null);

  useLayoutEffect(() => {
    const widget = root.current;
    const buttons = names.current;
    if (!widget || !buttons) return;
    const find = <T extends Element>(selector: string) => widget.querySelector<T>(selector)!;
    let loop: { wake: () => void; stop: () => void } | null = null;
    const own = new MapEngine(
      {
        drawing: find<SVGSVGElement>("[data-drawing]"),
        dots: find<SVGSVGElement>("[data-dots]"),
        grid: find<SVGRectElement>("[data-grid]"),
        names: buttons,
        card: () => widget.querySelector<HTMLElement>("[data-iso-card]"),
      },
      {
        wake: () => loop?.wake(),
        entrance: performance.now() - (left.get(mapId) ?? Number.NEGATIVE_INFINITY) > SAME_VISIT,
      },
    );
    engine.current = own;
    loop = runWhileSeen(widget, (seconds) => own.step(seconds));
    return () => {
      loop?.stop();
      engine.current = null;
      left.set(mapId, performance.now());
    };
  }, [root, names, mapId]);

  useLayoutEffect(() => engine.current?.setStill(still), [still]);
  // After React drew the elements of the layout, and before the page shows them.
  useLayoutEffect(() => {
    if (!layout) return;
    engine.current?.setLayout(map, layout);
    engine.current?.step(0);
  }, [map, layout]);
  useEffect(() => engine.current?.setAttention({ focus, picked, lit }), [focus, picked, lit]);
  useLayoutEffect(() => {
    if (card !== null) engine.current?.cardChanged();
  }, [card]);
  return engine;
}

/**
 * Calls `step` in each frame while the element is on the screen and the tab is visible. The loop
 * sleeps when `step` has nothing more to do, until `wake`.
 */
function runWhileSeen(
  element: Element,
  step: (seconds: number) => boolean,
): { wake: () => void; stop: () => void } {
  let onScreen = true;
  let asleep = false;
  let frame = 0;
  let last: number | null = null;
  const draw = (now: number) => {
    // A frame after a pause is a short one, so nothing jumps.
    const seconds = last === null ? 0 : Math.min(0.05, (now - last) / 1000);
    last = now;
    asleep = !step(seconds);
    frame = 0;
    run();
  };
  const run = () => {
    const runs = onScreen && !document.hidden && !asleep;
    if (runs && frame === 0) frame = requestAnimationFrame(draw);
    if (runs) return;
    cancelAnimationFrame(frame);
    [frame, last] = [0, null];
  };
  const observer = new IntersectionObserver(([entry]) => {
    onScreen = entry?.isIntersecting ?? true;
    run();
  });
  observer.observe(element);
  document.addEventListener("visibilitychange", run);
  run();
  return {
    wake() {
      asleep = false;
      run();
    },
    stop() {
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener("visibilitychange", run);
    },
  };
}
