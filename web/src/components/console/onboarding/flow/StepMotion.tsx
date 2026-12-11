"use client";

import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

/**
 * The motion between two steps of the flow: the new step's content fades in with a slight shift in
 * the step's direction (`step-transitions.css`), and the card grows or shrinks to it
 * (`SmoothHeight`). Plain CSS and a measured height, so every browser draws it the same. The same
 * step re-read (a refresh while GitHub's detection runs) does not fade: only a new step mounts.
 */
export function StepContent({
  step,
  index,
  children,
}: {
  step: string;
  /** The step's place in the flow, from one: it says the way, forward or back. */
  index: number;
  children: ReactNode;
}) {
  const shown = useRef({ step, index, way: "forward" as "forward" | "back" });
  if (shown.current.step !== step) {
    shown.current = { step, index, way: index < shown.current.index ? "back" : "forward" };
  }
  return (
    <div key={step} className="onboarding-step-enter" data-step-way={shown.current.way}>
      {children}
    </div>
  );
}

/**
 * The card's content at its measured height, so a change of height (a new step, a list that
 * folds) is a transition instead of a jump. CSS cannot animate to `height: auto` when only the
 * content changes, and `interpolate-size` is not in Safari: the height is read from the content
 * and set in pixels. The box clips while it is smaller than the content; its padding, taken back
 * by a negative margin, keeps focus rings at the edges visible.
 */
export function SmoothHeight({ children }: { children: ReactNode }) {
  const inner = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    const element = inner.current;
    if (!element) return;
    setHeight(element.offsetHeight);
    const observer = new ResizeObserver(() => setHeight(element.offsetHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      className="onboarding-height -m-1 overflow-hidden"
      style={height === null ? undefined : { height }}
    >
      <div ref={inner} className="p-1">
        {children}
      </div>
    </div>
  );
}
