import { type RefObject, useLayoutEffect, useRef, useState } from "react";

/** The width from which the evidence fills its place (`@min-[540px]/evidence`). */
const WIDE = 540;

/**
 * How many rows of `row` px a list has room for. Null in a narrow place, where the evidence has its
 * own height. The height of the list must not follow from how many rows it shows.
 */
export function useRowsThatFit<T extends HTMLElement>(
  row: number,
): { ref: RefObject<T | null>; fits: number | null } {
  const ref = useRef<T>(null);
  const [fits, setFits] = useState<number | null>(null);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const measure = () =>
      setFits(
        box.clientWidth < WIDE ? null : Math.max(1, Math.floor((box.clientHeight + 1) / row)),
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [row]);
  return { ref, fits };
}
