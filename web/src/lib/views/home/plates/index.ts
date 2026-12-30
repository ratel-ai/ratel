import { calmPlate } from "./calm";
import { isSea } from "./forms";
import type { PlateFrame } from "./frame";
import { inksOf, type PlateColors } from "./inks";
import { mountainsPlate } from "./mountains";
import { clamp } from "./noise";
import type { Plate, PlateState, Region } from "./plate";
import type { PlatePicture } from "./points";
import { engrave } from "./press";
import { reedsPlate } from "./reeds";
import { ringPlate } from "./ring";
import { rosettePlate } from "./rosette";
import { seaPlate } from "./sea";
import { tunnelsPlate } from "./tunnels";

/** The engraved pictures: one plate for each kind of data. This is what loads after the page. */

export type { Plate, PlateState } from "./plate";

export function plateOf(picture: PlatePicture, frame: PlateFrame): Plate {
  switch (picture.kind) {
    case "ring":
      return ringPlate(picture, frame);
    case "hills":
      return isSea(picture) ? seaPlate(picture, frame) : mountainsPlate(picture, frame);
    case "tunnel":
      return tunnelsPlate(picture, frame);
    case "stems":
      return reedsPlate(picture, frame);
    case "plain":
      return calmPlate(picture, frame);
    case "rosette":
      return rosettePlate(picture, frame);
  }
}

/**
 * Prints a plate on a canvas, or with `region` (in CSS px) only the part of it that is there. The canvas
 * stays clear where no line is.
 */
export function printPlate(
  context: CanvasRenderingContext2D,
  plate: Plate,
  colors: PlateColors,
  state: PlateState,
  density: number,
  region?: Region,
): void {
  const { width, height } = context.canvas;
  const x = region ? clamp(Math.floor((region.x - region.r) * density), 0, width - 1) : 0;
  const y = region ? clamp(Math.floor((region.y - region.r) * density), 0, height - 1) : 0;
  const size = region ? Math.ceil(region.r * 2 * density) : Number.POSITIVE_INFINITY;
  const image = context.createImageData(Math.min(size, width - x), Math.min(size, height - y));
  const inks = inksOf(colors);
  for (const lines of plate.layers(state)) {
    engrave(
      { data: image.data, x, y, width: image.width, height: image.height, density },
      lines,
      inks,
      plate.setting,
    );
  }
  context.putImageData(image, x, y);
}
