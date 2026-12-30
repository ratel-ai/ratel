import type { Plate, Region } from "./plate";

/** How the moons that only the fix fills become full, one after the other. Pure. */

/** The first one starts when most of the ink of the picture is there. In ms. */
const FILL = { after: 450, each: 190, most: 1600 };

/** How many moons are full at a time after the start of the picture: from 0 to `fills`. */
export function filledAt(fills: number, time: number): number {
  const long = Math.min(FILL.most - FILL.after, FILL.each * fills);
  return Math.min(1, Math.max(0, (time - FILL.after) / long)) * fills;
}

/** The parts of the picture that change between two states of the fill. */
export function changedBetween(plate: Plate, from: number, to: number): Region[] {
  const regions: Region[] = [];
  for (let order = Math.floor(from); order < to; order++) {
    const index = plate.fillAt(order);
    const region = index === null ? null : plate.near(index);
    if (region) regions.push(region);
  }
  return regions;
}

/** The parts of the picture that change when the pointer goes from one moon to another. */
export function changedUnder(plate: Plate, from: number | null, to: number | null): Region[] {
  return [from, to].flatMap((index) => {
    const region = index === null ? null : plate.near(index);
    return region ? [region] : [];
  });
}
