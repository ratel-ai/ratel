import { landscapeOf } from "@/lib/console/onboarding/landscape";
import { CORE_WORDS, isCoreStep } from "@/lib/console/onboarding/plan/core";
import type { NeedsYouSetup } from "@/lib/views/home/needs-you";

/** The landscape of a setup card, in the place of the picture. A step of an edition has the land alone. */
export function HudLandscape({ setup: { step, hasRun } }: { setup: NeedsYouSetup }) {
  const pose = isCoreStep(step) ? (CORE_WORDS[step].pose ?? null) : null;
  const name = landscapeOf(pose, hasRun ? "sunrise" : "night");
  return (
    <picture className="hud-card-landscape">
      <source srcSet={`/landscapes/${name}.avif`} type="image/avif" />
      <img src={`/landscapes/${name}.webp`} alt="" decoding="async" draggable={false} />
    </picture>
  );
}
