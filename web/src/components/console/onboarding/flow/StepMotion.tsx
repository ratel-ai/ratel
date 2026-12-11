"use client";

import { type ReactNode, useLayoutEffect, useRef, ViewTransition } from "react";

/**
 * The motion between two steps of the flow, on the browser's view transitions (React's
 * `ViewTransition`; Next runs each navigation as a transition). The card morphs to the new step's
 * size, and the step's content crossfades with a small shift in the step's direction. The styles
 * are in `step-transitions.css`: quick, no bounce, crossfade only with reduced motion, and the
 * page takes clicks while it moves. A browser without view transitions changes at once.
 */

/** A part of the step's frame that moves with the card instead of jumping: by its name. */
export function MovingPart({ name, children }: { name: string; children: ReactNode }) {
  return (
    <ViewTransition name={name} update="onboarding-morph">
      {children}
    </ViewTransition>
  );
}

/**
 * The step's own content: a new step leaves and enters, the same step re-read (a refresh while
 * GitHub's detection runs) does not animate. `index` says the way: forward or back.
 */
export function StepContent({
  step,
  index,
  children,
}: {
  step: string;
  index: number;
  children: ReactNode;
}) {
  const shown = useRef(index);
  // Read by the transition's styles as it starts, after this commit.
  useLayoutEffect(() => {
    document.documentElement.dataset.stepWay = index < shown.current ? "back" : "forward";
    shown.current = index;
  }, [index]);
  return (
    <ViewTransition key={step} enter="onboarding-step" exit="onboarding-step" update="none">
      {children}
    </ViewTransition>
  );
}
