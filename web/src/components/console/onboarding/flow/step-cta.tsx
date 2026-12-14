"use client";

import { type ReactNode, useEffect, useState } from "react";
import { createPortal } from "react-dom";

/** The place in the row under a step (`StepActions`) where the step's own action goes. */
export const STEP_CTA_SLOT = "onboarding-step-cta";

/**
 * A step's main action (Add scorer, Connect GitHub, …), drawn in the row under the step, after
 * Skip for now. It appears once the page runs in the browser.
 */
export function StepCta({ children }: { children: ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => setSlot(document.getElementById(STEP_CTA_SLOT)), []);
  return slot ? createPortal(children, slot) : null;
}
