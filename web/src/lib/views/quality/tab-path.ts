import type { QualityTab } from "./model";

/** Segments under the project that land on a tab other than Misses, old addresses included. */
const LANDS_ON: readonly (readonly [RegExp, QualityTab])[] = [
  [/\/quality\/(descriptions|suggestions)(\/|$)/, "descriptions"],
  [/\/improvement\/match-quality(\/|$)/, "descriptions"],
  [/\/quality\/experiments(\/|$)/, "experiments"],
  [/\/calibration(\/|$)/, "experiments"],
];

/**
 * The Quality tab an address shows, for the skeleton, which loads before the page knows its tab:
 * Descriptions and Experiments by their path (and the old addresses that redirect there), else
 * Misses. Pure and import-free, so a client component can read it.
 */
export function qualityTabFromPath(pathname: string): QualityTab {
  return LANDS_ON.find(([pattern]) => pattern.test(pathname))?.[1] ?? "misses";
}
