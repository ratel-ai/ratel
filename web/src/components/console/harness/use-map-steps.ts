"use client";

import { usePrefersReducedMotion } from "@ratel/design-system/use-prefers-reduced-motion";
import { useEffect, useState } from "react";

const STEP_MS = 1_700;

/**
 * The step of the run that the map shows now. Null: nothing moves, because the reader asked for less
 * motion or paused it. It waits while the tab is hidden.
 */
export function useMapSteps(count: number): {
  step: number | null;
  paused: boolean;
  /** Null with reduced motion: there is nothing to pause. */
  toggle: (() => void) | null;
} {
  const reduced = usePrefersReducedMotion();
  const [paused, setPaused] = useState(false);
  const [step, setStep] = useState<number | null>(null);
  const still = reduced || paused;

  useEffect(() => {
    if (still) return setStep(null);
    const timer = setInterval(() => {
      if (document.hidden) return;
      setStep((now) => (now === null ? 0 : (now + 1) % count));
    }, STEP_MS);
    return () => clearInterval(timer);
  }, [still, count]);

  return { step, paused, toggle: reduced ? null : () => setPaused((now) => !now) };
}
