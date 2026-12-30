import type { OnboardingPose } from "@/lib/contracts/onboarding-plan";

/** The name of the landscape of a setup card, in `public/landscapes`; the land alone for no pose. */
export const landscapeOf = (pose: OnboardingPose | null, mood: "night" | "sunrise"): string =>
  `${mood === "night" ? "night" : "day"}-${pose ?? "empty"}`;

/** The badger with the disc behind it, as a share of the width of the picture. */
const BADGER = 0.79;
/** Smaller than this the lines of the picture run together. */
const LEAST = 0.62;

/**
 * How large the landscape is on a card of this width when the words leave it this height, as a share
 * of its full size: the sky goes first, and then the land gets smaller, so the badger is whole.
 */
export const landSize = (width: number, height: number): number =>
  Math.min(1, Math.max(LEAST, Number((height / (width * BADGER)).toFixed(3))));
