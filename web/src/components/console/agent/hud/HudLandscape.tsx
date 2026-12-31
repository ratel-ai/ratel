import { landscapeOf } from "@/lib/console/onboarding/landscape";
import type { NeedsYouSetup } from "@/lib/views/home/needs-you";

/** The landscape of a setup card, in the place of the picture. A step with no pose has the land alone. */
export function HudLandscape({ setup: { pose, hasRun } }: { setup: NeedsYouSetup }) {
  const name = landscapeOf(pose ?? null, hasRun ? "sunrise" : "night");
  return (
    <picture className="hud-card-landscape">
      <source srcSet={`/landscapes/${name}.avif`} type="image/avif" />
      <img src={`/landscapes/${name}.webp`} alt="" decoding="async" draggable={false} />
    </picture>
  );
}
