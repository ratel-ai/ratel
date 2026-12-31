import { calmPlate } from "./calm";
import { isSea } from "./forms";
import type { PlateFrame } from "./frame";
import { mountainsPlate } from "./mountains";
import type { Plate } from "./plate";
import type { PlatePicture } from "./points";
import { reedsPlate } from "./reeds";
import { ringPlate } from "./ring";
import { rosettePlate } from "./rosette";
import { seaPlate } from "./sea";
import { tunnelsPlate } from "./tunnels";

/** The engraved pictures: one plate for each kind of data. This is what loads after the page. */

export type { Plate, PlateState } from "./plate";
export { printPlate } from "./print";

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
