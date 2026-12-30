import type { PlateFrame } from "@/lib/views/home/plates/frame";
import type { Plate } from "@/lib/views/home/plates/plate";
import type { PlatePicture } from "@/lib/views/home/plates/points";
import { printPlate } from "@/lib/views/home/plates/print";
import { ringPlate } from "@/lib/views/home/plates/ring";

/**
 * The engraved pictures inside a view (aliased by scripts/build.mts). A view reads no evidence, so a
 * card has only the picture that it carries: the ring of a fix's test.
 */
export { printPlate };

export function plateOf(picture: PlatePicture, frame: PlateFrame): Plate {
  if (picture.kind !== "ring") throw new Error(`a view has no picture "${picture.kind}"`);
  return ringPlate(picture, frame);
}
