import { aboveOf } from "./above";
import { AWAY, firstView, type View } from "./first-view";
import type { SystemsMap } from "./model";
import { type Box, DETAIL, rowsAt } from "./names";
import { placesOf, type Words } from "./places";
import type { PlannedPart } from "./plan";
import { axesAt } from "./project";

/** The two views of a map in a widget: from the side, and from above. */
export interface MapLayout {
  /** The map that these places are of. A new graph has a new map first, and its places later. */
  map: SystemsMap;
  side: View;
  above: View;
  /** From above, all names have their second row from this zoom. */
  allRowsFrom: number;
  width: number;
  height: number;
  controls: readonly Box[];
  words: Words;
}

/** From above, the map can go this far away from the controls before a number hides, in px. */
const FAR = 200;
/** The other numbers come when the user zooms in by this much. */
const NEARER = 0.02;

export function layoutOf(
  map: SystemsMap,
  plan: readonly PlannedPart[],
  widget: Pick<MapLayout, "width" | "height" | "controls" | "words">,
): MapLayout {
  const { words } = widget;
  const needsLook = (id: string) => map.system(id)?.unhealthy ?? false;
  const whole = { ...widget, weigh: (id: string) => map.system(id)?.count ?? 0 };
  const side = firstView((zoom) => {
    const axes = axesAt(0, zoom);
    const parts = plan.map((part) => placesOf(part, words, axes));
    return { axes, parts, rowsOf: (id) => rowsAt(zoom, needsLook(id)) };
  }, whole);
  const fromAbove = (rowsFrom: number, away = AWAY) =>
    firstView(
      (zoom) => {
        const rowsOf = (id: string) => rowsAt(zoom, needsLook(id), rowsFrom);
        const parts = side.parts.map((places) => aboveOf(places, words, zoom, rowsOf));
        return { axes: axesAt(1, zoom), parts, rowsOf };
      },
      whole,
      away,
    );
  // All reasons and all numbers, when the full map fits with them. Else only the reasons at first.
  const near = fromAbove(0);
  const full = near.fits ? near : fromAbove(0, FAR);
  if (full.fits) return { map, side, above: full, allRowsFrom: full.zoom, ...widget };
  const above = fromAbove(Number.POSITIVE_INFINITY);
  const allRowsFrom = Math.max(DETAIL.second, above.zoom + NEARER);
  return { map, side, above, allRowsFrom, ...widget };
}
