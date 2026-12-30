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

/** One picture of a card. `came`: the browser has it. */
export type Layer = { name: string; came: boolean };

/** The card asks for this picture: it lies on the ones before it. */
export function ask(layers: readonly Layer[], name: string): readonly Layer[] {
  if (layers.at(-1)?.name === name) return layers;
  const known = layers.find((layer) => layer.name === name);
  return [...layers.filter((layer) => layer !== known), known ?? { name, came: false }];
}

/** A picture is here. The one that the card asked for needs no older one that is not here yet. */
export function came(layers: readonly Layer[], name: string): readonly Layer[] {
  if (!layers.some((layer) => layer.name === name && !layer.came)) return layers;
  const now = layers.map((layer) => (layer.name === name ? { ...layer, came: true } : layer));
  return now.at(-1)?.name === name ? now.filter((layer) => layer.came) : now;
}

/** The last picture shows, and the one before it only until the last one is here. */
export function shown(layers: readonly Layer[], layer: Layer): boolean {
  const last = layers.at(-1);
  return layer.came && (layer === last || !last?.came);
}
