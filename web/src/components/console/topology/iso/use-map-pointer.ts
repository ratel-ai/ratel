"use client";

import {
  type MouseEvent,
  type PointerEvent,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import type { Point } from "@/lib/views/project-entities/iso/project";
import type { MapEngine } from "./map-engine";

/** A press that moves less than this is a click, in px. */
const CLICK = 4;

/**
 * The pointer on the map: it points at systems and lines, opens a card with a press, and moves the
 * map with a drag. Two fingers, or the wheel with Ctrl or ⌘, zoom; a plain wheel scrolls the page.
 */
export function useMapPointer({
  root,
  engine,
  setFocus,
  setPicked,
}: {
  root: RefObject<HTMLDivElement | null>;
  engine: RefObject<MapEngine | null>;
  setFocus: (id: string | null) => void;
  setPicked: (change: (id: string | null) => string | null) => void;
}) {
  const [dragging, setDragging] = useState(false);
  const presses = useRef(new Map<number, Point>());
  /** The press became a drag or a pinch, so its click is none. */
  const moved = useRef(false);

  useEffect(() => {
    const widget = root.current;
    if (!widget) return;
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      engine.current?.zoom(Math.exp(-event.deltaY * 0.01), placeIn(widget, event));
    };
    widget.addEventListener("wheel", wheel, { passive: false });
    return () => widget.removeEventListener("wheel", wheel);
  }, [root, engine]);

  const point = (event: PointerEvent<HTMLElement>) => {
    const at = placeIn(event.currentTarget, event);
    engine.current?.setPointer(at);
    setFocus(isOverlay(event.target) ? null : idAt(event.target, at));
  };
  const idAt = (target: EventTarget, at: Point) =>
    nameOf(target) ?? engine.current?.hit(at) ?? null;

  const end = (event: PointerEvent<HTMLElement>) => {
    if (!presses.current.delete(event.pointerId) || presses.current.size > 0) return;
    if (!moved.current) return;
    engine.current?.release();
    setDragging(false);
  };

  return {
    dragging,
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if (event.button !== 0 || isOverlay(event.target)) return;
      if (presses.current.size === 0) moved.current = false;
      presses.current.set(event.pointerId, placeIn(event.currentTarget, event));
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      // The button came up where the map did not see it.
      if (event.buttons === 0) end(event);
      const from = presses.current.get(event.pointerId);
      if (!from) {
        if (presses.current.size === 0 && event.pointerType !== "touch") point(event);
        return;
      }
      const at = placeIn(event.currentTarget, event);
      if (!moved.current && Math.hypot(at.x - from.x, at.y - from.y) < CLICK) return;
      if (!moved.current) {
        moved.current = true;
        event.currentTarget.setPointerCapture(event.pointerId);
        setDragging(true);
        setFocus(null);
      }
      const other = [...presses.current].find(([id]) => id !== event.pointerId)?.[1];
      // Two fingers move the map with their middle, and zoom with their distance.
      const share = other ? 0.5 : 1;
      engine.current?.drag((at.x - from.x) * share, (at.y - from.y) * share);
      if (other) {
        const factor = distance(at, other) / Math.max(1, distance(from, other));
        engine.current?.zoom(factor, { x: (at.x + other.x) / 2, y: (at.y + other.y) / 2 });
      }
      presses.current.set(event.pointerId, at);
    },
    onPointerUp: end,
    onPointerCancel: end,
    onPointerLeave() {
      if (presses.current.size === 0) setFocus(null);
    },
    /** A press, or Enter and Space on a name: they make a click too. */
    onClick(event: MouseEvent<HTMLElement>) {
      if (moved.current) {
        moved.current = false;
        return;
      }
      if (isOverlay(event.target)) return;
      const at = placeIn(event.currentTarget, event);
      const hit = nameOf(event.target) ?? engine.current?.hit(at) ?? null;
      const system = hit !== null && engine.current?.isSystem(hit) ? hit : null;
      setPicked((open) => (system === open ? null : system));
    },
  };
}

// — Helpers ——————————————————————————————————————————————————————————————————

const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

function placeIn(widget: Element, { clientX, clientY }: { clientX: number; clientY: number }) {
  const { left, top } = widget.getBoundingClientRect();
  return { x: clientX - left, y: clientY - top };
}

/** The controls and the open card are over the map. */
const isOverlay = (target: EventTarget): boolean =>
  (target as Element).closest("[data-control], [data-iso-card]") !== null;

const nameOf = (target: EventTarget): string | null =>
  (target as Element).closest<HTMLElement>("[data-name]")?.dataset.name ?? null;
