import type { FocusEvent, PointerEvent } from "react";

/*
 * Starts and stops the rail icon's loop (`nav-icon-motion.css`). The row holds
 * `data-nav-motion="on"` while hovered or focused from the keyboard. On leave it turns to
 * "ending" and stays until the loop reaches the end of its cycle, where every part is at rest,
 * so the glyph stops there instead of jumping back. Writes the attribute straight on the element:
 * no render for a hover.
 */

const ATTR = "data-nav-motion";

function start(row: HTMLElement): void {
  row.setAttribute(ATTR, "on");
}

function stop(row: HTMLElement): void {
  if (row.getAttribute(ATTR) !== "on") return;
  row.setAttribute(ATTR, "ending");
  const finish = (event: AnimationEvent): void => {
    // Only the icon's own loop counts (the row also holds the pending-link spinner).
    if (!(event.target instanceof Element) || !event.target.closest("[data-nav-icon]")) return;
    row.removeEventListener("animationiteration", finish);
    if (row.getAttribute(ATTR) === "ending") row.removeAttribute(ATTR);
  };
  row.addEventListener("animationiteration", finish);
}

/** Spread on a rail row (a link or a menu trigger) that holds a `data-nav-icon` glyph. */
export const iconMotionHandlers = {
  onPointerEnter(event: PointerEvent<HTMLElement>): void {
    if (event.pointerType !== "touch") start(event.currentTarget);
  },
  onPointerLeave(event: PointerEvent<HTMLElement>): void {
    stop(event.currentTarget);
  },
  onFocus(event: FocusEvent<HTMLElement>): void {
    if (event.currentTarget.matches(":focus-visible")) start(event.currentTarget);
  },
  onBlur(event: FocusEvent<HTMLElement>): void {
    stop(event.currentTarget);
  },
};
