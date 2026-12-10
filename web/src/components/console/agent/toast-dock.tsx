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
const VARS = ["--toast-dock-bottom", "--toast-dock-x", "--toast-dock-width"] as const;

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
export function ConsoleToaster() {
  const container = useSyncExternalStore(
    subscribe,
    () => slot,
    () => null,
  );
  return <Toaster placement="docked" container={container} />;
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
    const place = () => {
      const shown = [...element.children].filter(
        (child): child is HTMLElement =>
          child instanceof HTMLElement &&
          !child.hidden &&
          !child.hasAttribute("data-toast-slot") &&
          child.getBoundingClientRect().height > 0,
      );
      const bottom = shown.at(-1);
      if (!bottom) {
        clear();
        return;
      }
      const top = Math.min(...shown.map((child) => child.getBoundingClientRect().top));
      const base = bottom.getBoundingClientRect();
      style.setProperty("--toast-dock-bottom", `${window.innerHeight - top + GAP_PX}px`);
      style.setProperty("--toast-dock-x", `${base.left + base.width / 2}px`);
      style.setProperty("--toast-dock-width", `${base.width}px`);
    };
    place();
    const sizes = new ResizeObserver(place);
    const watch = () => {
      sizes.disconnect();
      sizes.observe(element);
      for (const child of element.children) sizes.observe(child);
    };
    watch();
    const changes = new MutationObserver(() => {
      watch();
      place();
    });
    changes.observe(element, {
      childList: true,
      subtree: false,
      attributes: true,
      attributeFilter: ["hidden"],
    });
    for (const child of element.children)
      changes.observe(child, { attributes: true, attributeFilter: ["hidden"] });
    window.addEventListener("resize", place);
    return () => {
      sizes.disconnect();
      changes.disconnect();
      window.removeEventListener("resize", place);
      clear();
    };
  }, [root, hidden]);
}
