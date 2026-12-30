import type { OnboardingPose } from "@/lib/contracts/onboarding-plan";

/** The name of the landscape of a setup card, in `public/landscapes`; the land alone for no pose. */
export const landscapeOf = (pose: OnboardingPose | null, mood: "night" | "sunrise"): string =>
  `${mood === "night" ? "night" : "day"}-${pose ?? "empty"}`;
