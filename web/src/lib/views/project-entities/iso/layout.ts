import { aboveOf } from "./above";
import { firstView, type View } from "./first-view";
import type { SystemsMap } from "./model";
import { type Box, rowsAt } from "./names";
import { placesOf, type Words } from "./places";
import type { PlannedPart } from "./plan";
import { axesAt } from "./project";

/** The two views of a map in a widget: from the side, and from above. */
export interface MapLayout {
  /** The map that these places are of. A new graph has a new map first, and its places later. */
  map: SystemsMap;
  side: View;
  above: View;
  width: number;
  height: number;
  controls: readonly Box[];
  words: Words;
}

export function layoutOf(
  map: SystemsMap,
  plan: readonly PlannedPart[],
  widget: Pick<MapLayout, "width" | "height" | "controls" | "words">,
): MapLayout {
  const { words } = widget;
  const rowsOf = (zoom: number) => (id: string) => rowsAt(zoom, map.system(id)?.unhealthy ?? false);
  const whole = { ...widget, weigh: (id: string) => map.system(id)?.count ?? 0 };
  const side = firstView((zoom) => {
    const axes = axesAt(0, zoom);
    const parts = plan.map((part) => placesOf(part, words, axes));
    return { axes, parts, rowsOf: rowsOf(zoom) };
  }, whole);
  const above = firstView((zoom) => {
    const parts = side.parts.map((places) => aboveOf(places, words, zoom, rowsOf(zoom)));
    return { axes: axesAt(1, zoom), parts, rowsOf: rowsOf(zoom) };
  }, whole);
  return { map, side, above, ...widget };
}
