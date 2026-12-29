"use client";

import { usePrefersReducedMotion } from "@ratel/design-system/use-prefers-reduced-motion";
import { type RefObject, useEffect } from "react";

/** The class of the row that Root cause analysis points at: it blinks three times (`ratel.css`). */
export const POINTED_ROW = "row-blink";

/**
 * The row to point at when what is open in the list changes: the one Root cause analysis just
 * opened, while its panel is still in the address. A row opened from the list itself, by `j` and
 * `k` or by a link that loaded the page (`before` undefined) is not pointed at. Pure.
 */
export function pointedRow(
  before: string | null | undefined,
  now: string | null,
  analysisOpen: boolean,
): string | null {
  return before !== undefined && analysisOpen ? now : null;
}

/** Brings the pointed row into view, beside the panel that tells it. An issue in no row moves nothing. */
export function useShowPointedRow(list: RefObject<HTMLElement | null>, key: string | null) {
  const still = usePrefersReducedMotion();
  useEffect(() => {
    if (!key) return;
    list.current
      ?.querySelector(`.${POINTED_ROW}`)
      ?.scrollIntoView({ block: "center", behavior: still ? "auto" : "smooth" });
  }, [key, list, still]);
}
