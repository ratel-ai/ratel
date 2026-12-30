import type { CardPicture } from "../pictures/choose";
import type { PlateFrame } from "./frame";
import { inksOf, type PlateColors } from "./inks";
import { mountainsPlate } from "./mountains";
import type { Plate, PlateState } from "./plate";
import { engrave, type Print } from "./press";
import { ringPlate } from "./ring";
import { seaPlate } from "./sea";

/** The engraved pictures: one plate for each kind of data. This is what loads after the page. */

export type { Plate, PlateState } from "./plate";

export function plateOf(picture: CardPicture, frame: PlateFrame): Plate | null {
  switch (picture.kind) {
    case "ring":
      return ringPlate(picture, frame);
    case "hills":
      return picture.limit ? seaPlate(picture, frame) : mountainsPlate(picture, frame);
    default:
      return null;
  }
}

/** Prints a plate into the pixels of an `ImageData`, or the part of it that these pixels show. */
export function printPlate(to: Print, plate: Plate, colors: PlateColors, state: PlateState): void {
  const inks = inksOf(colors);
  for (const lines of plate.layers(state)) engrave(to, lines, inks, plate.setting);
}
