import { bandPath } from "@/lib/views/intents/topics-flow-layout";

/**
 * The ribbons from a group's row to each of its kinds on the Hallucinations
 * page, drawn like the ribbons of Intents › Flows: each is as thick as the
 * kind's share of the group. They leave the group's row as one bundle and
 * fan out to the kinds' rows, so the busiest kind reads at a glance.
 * "side": the kinds sit to the right of the row, and the bundle leaves from
 * its middle. "under": they sit below it, and the bundle leaves from the top.
 */

export const KIND_RIBBON_GEOMETRY = {
  /** One kind's row, in pixels; the kinds' list uses the same height. */
  rowHeight: 32,
  /** The whole group's bundle where it leaves the row. */
  source: 16,
  width: 40,
  /** The thinnest a ribbon gets, so a sliver still shows. */
  minBand: 1.5,
} as const;

const G = KIND_RIBBON_GEOMETRY;

export interface KindRibbon {
  thickness: number;
  /** Where its top edge leaves and arrives. */
  y0: number;
  y1: number;
  path: string;
}

export function kindRibbons(
  occurrences: readonly number[],
  from: "side" | "under",
): { width: number; height: number; ribbons: KindRibbon[] } {
  const height = occurrences.length * G.rowHeight;
  const total = occurrences.reduce((sum, count) => sum + count, 0);
  const thickness = occurrences.map((count) =>
    Math.max(G.minBand, total === 0 ? 0 : (count / total) * G.source),
  );
  const bundle = thickness.reduce((sum, band) => sum + band, 0);
  let y0 = from === "side" ? height / 2 - bundle / 2 : 0;
  const ribbons = thickness.map((band, index) => {
    const y1 = index * G.rowHeight + G.rowHeight / 2 - band / 2;
    const ribbon = { thickness: band, y0, y1, path: bandPath(0, y0, G.width, y1, band) };
    y0 += band;
    return ribbon;
  });
  return { width: G.width, height, ribbons };
}
