"use client";

import { Toaster } from "@ratel/design-system/toast";
import { type RefObject, useLayoutEffect, useSyncExternalStore } from "react";

/**
 * The console's toasts sit on the floating agent: centred, 8px over what is at the bottom of the
 * page (the pill, or the open box), at its width, and they follow it as it grows or shrinks. With
 * the HUD open on its cards they show inside it, as a strip between the cards and the box.
 * Without the agent they sit at the bottom centre.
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

// The HUD's strip, while it has one: the toaster shows in it.
let slot: HTMLElement | null = null;
const listeners = new Set<() => void>();

/** The HUD's strip, as a ref callback: set while it is mounted, null once it goes. */
export function setToastSlot(element: HTMLElement | null): void {
  if (slot === element) return;
  slot = element;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The console's toaster: docked on the agent, or in the HUD's strip when it has one. */
export function ConsoleToaster({ docked }: { docked: boolean }) {
  const container = useSyncExternalStore(
    subscribe,
    () => slot,
    () => null,
  );
  // Without the floating agent (no `agents`, or the Agent page) the toasts stay in their corner.
  return docked ? <Toaster placement="docked" container={container} /> : <Toaster />;
}

/**
 * Keeps the dock over the agent's widget: the top of what shows (chips, cards, box or pill), the
 * centre and the width of what is at the bottom. A hidden widget leaves the toasts at the bottom
 * centre.
 */
export function useToastDock(root: RefObject<HTMLElement | null>, hidden: boolean): void {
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
          child instanceof HTMLElement &&
          !child.hidden &&
          !child.hasAttribute("data-toast-slot") &&
          child.offsetHeight > 0,
      );
      const bottom = shown.at(-1);
      if (!bottom) {
        clear();
        return;
      }
      const frame = element.getBoundingClientRect();
      const top = frame.top + Math.min(...shown.map((child) => child.offsetTop));
      style.setProperty("--toast-dock-ms", `${now < jumpEnds ? JUMP_MS : 0}ms`);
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
  }, [root, hidden]);
}
