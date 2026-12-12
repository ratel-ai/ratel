"use client";

import { Toaster } from "@ratel/design-system/toast";
import { type RefObject, useLayoutEffect } from "react";

/**
 * The console's toasts sit on the floating agent: centred, 8px over the top of what shows (the
 * pill or the open box), at its width, and they follow it as it grows or shrinks. With the HUD open
 * on its cards they are the front of the cards' pile: on its bottom edge, at its width. They are the
 * same toasts in the same place of the page all along, so they move from one place to the other.
 * With the widget tucked away (Hide) they stand over its edge. Without the agent they sit at the
 * bottom centre.
 */
const GAP_PX = 8;
// A jump (the pill opens into the box, the cards come or go) eases there with the box's own curve
// and time (`pill-grow`); a change in between (the pill's width, the box's text growing) is
// followed at once, since an easing that starts again on every frame only trails behind.
const JUMP_MS = 170;
const VARS = [
  "--toast-dock-bottom",
  "--toast-dock-x",
  "--toast-dock-width",
  "--toast-dock-ms",
] as const;

/** The console's toaster: docked on the floating agent, or in its corner. */
export function ConsoleToaster({ docked }: { docked: boolean }) {
  // Without the floating agent (no `agents`, or the Agent page) the toasts stay in their corner.
  return <Toaster placement={docked ? "docked" : "corner"} />;
}

/**
 * Keeps the dock over the agent's widget: the top of what shows (chips, cards, box or pill), the
 * centre and the width of what is at the bottom; or, with the cards open, the bottom edge, the
 * centre and the width of their pile (`data-hud-deck`). With the widget tucked away (`edge`), over
 * the edge at its own width. A hidden widget leaves the toasts at the bottom centre.
 */
export function useToastDock(
  root: RefObject<HTMLElement | null>,
  hidden: boolean,
  edge: RefObject<HTMLElement | null> | null = null,
): void {
  useLayoutEffect(() => {
    const style = document.documentElement.style;
    const clear = () => {
      for (const name of VARS) style.removeProperty(name);
    };
    const element = root.current;
    if (!element || hidden) {
      clear();
      return;
    }
    const tucked = edge?.current;
    if (tucked) return dockOnEdge(tucked, style, clear);
    // Until then a change still eases, with the jump it is part of.
    let jumpEnds = 0;
    const place = (jump: boolean) => {
      const now = performance.now();
      if (jump) jumpEnds = now + JUMP_MS;
      // Where things are laid out, without their transforms: the box that grows out of the pill
      // (`pill-grow`) or the cards that rise (`hud-rise`) are measured where they arrive, so the
      // toasts go there with them instead of where they are on the first frame.
      const shown = [...element.children].filter(
        (child): child is HTMLElement =>
          child instanceof HTMLElement && !child.hidden && child.offsetHeight > 0,
      );
      const bottom = shown.at(-1);
      if (!bottom) {
        clear();
        return;
      }
      const frame = element.getBoundingClientRect();
      style.setProperty("--toast-dock-ms", `${now < jumpEnds ? JUMP_MS : 0}ms`);
      const deck = element.querySelector<HTMLElement>("[data-hud-deck]");
      const at = deck && deck.offsetHeight > 0 ? laidOut(deck, element) : null;
      if (deck && at) {
        style.setProperty(
          "--toast-dock-bottom",
          `${window.innerHeight - (frame.top + at.top + deck.offsetHeight)}px`,
        );
        style.setProperty("--toast-dock-x", `${frame.left + at.left + deck.offsetWidth / 2}px`);
        style.setProperty("--toast-dock-width", `${deck.offsetWidth}px`);
        return;
      }
      const top = frame.top + Math.min(...shown.map((child) => child.offsetTop));
      style.setProperty("--toast-dock-bottom", `${window.innerHeight - top + GAP_PX}px`);
      style.setProperty(
        "--toast-dock-x",
        `${frame.left + bottom.offsetLeft + bottom.offsetWidth / 2}px`,
      );
      style.setProperty("--toast-dock-width", `${bottom.offsetWidth}px`);
    };
    place(false);
    const sizes = new ResizeObserver(() => place(false));
    const watch = () => {
      sizes.disconnect();
      sizes.observe(element);
      for (const child of element.children) sizes.observe(child);
      const deck = element.querySelector("[data-hud-deck]");
      if (deck) sizes.observe(deck);
    };
    watch();
    const changes = new MutationObserver(() => {
      watch();
      place(true);
    });
    changes.observe(element, {
      childList: true,
      subtree: false,
      attributes: true,
      attributeFilter: ["hidden"],
    });
    for (const child of element.children)
      changes.observe(child, { attributes: true, attributeFilter: ["hidden"] });
    const resized = () => place(false);
    window.addEventListener("resize", resized);
    return () => {
      sizes.disconnect();
      changes.disconnect();
      window.removeEventListener("resize", resized);
      clear();
    };
  }, [root, hidden, edge]);
}

/**
 * The toasts over the edge of the tucked-away widget, at their own width; a move there eases in.
 * A note that shows over the edge (the card toast, a hint: `data-edge-note`) keeps its room: the
 * toasts stand over it. Returns the cleanup.
 */
function dockOnEdge(edge: HTMLElement, style: CSSStyleDeclaration, clear: () => void): () => void {
  const strip = edge.parentElement ?? edge;
  const place = (ms: number) => {
    const box = edge.getBoundingClientRect();
    const notes = [...strip.querySelectorAll<HTMLElement>("[data-edge-note][data-on]")];
    // Laid out, without the rise they may be in the middle of.
    const top = Math.min(
      box.top,
      ...notes.map((note) => box.bottom - note.offsetHeight - noteBottom(note)),
    );
    style.setProperty("--toast-dock-ms", `${ms}ms`);
    style.setProperty("--toast-dock-bottom", `${window.innerHeight - top + GAP_PX}px`);
    style.setProperty("--toast-dock-x", `${box.left + box.width / 2}px`);
    style.removeProperty("--toast-dock-width");
  };
  place(JUMP_MS);
  const resized = () => place(0);
  window.addEventListener("resize", resized);
  const notes = new MutationObserver(() => place(JUMP_MS));
  notes.observe(strip, { subtree: true, attributes: true, attributeFilter: ["data-on"] });
  return () => {
    window.removeEventListener("resize", resized);
    notes.disconnect();
    clear();
  };
}

/** How far over the bottom of the window a note stands. */
function noteBottom(note: HTMLElement): number {
  return Number.parseFloat(getComputedStyle(note).bottom) || 0;
}

/**
 * Where `node` is laid out in `root`, without transforms (a pile that rises as the HUD opens is
 * measured where it arrives); null when `root` is not one of its offset parents.
 */
function laidOut(node: HTMLElement, root: HTMLElement): { top: number; left: number } | null {
  let top = 0;
  let left = 0;
  let at: HTMLElement | null = node;
  while (at && at !== root) {
    top += at.offsetTop;
    left += at.offsetLeft;
    at = at.offsetParent as HTMLElement | null;
  }
  return at === root ? { top, left } : null;
}
