import type { CardPicture } from "../pictures/choose";
import {
  calmForm,
  isSea,
  mountainsForm,
  type RosettePicture,
  ringForm,
  rosetteForm,
  type SeriesForm,
  seaForm,
} from "./forms";
import type { PlateFrame } from "./frame";
import { clamp } from "./noise";

/**
 * Where the marks of a page stand on a picture, in CSS px of its place: a count, the name of a limit, a
 * case, a place on the front line. Pure, from the same forms as the picture, and small: it does not load
 * the press.
 */

/** A card with only text has no data to draw: an ornament, as on the back of a card. */
export type PlatePicture = CardPicture | RosettePicture;

export type PlatePoint = { x: number; y: number };

export type PlatePoints = {
  /** The free circle in a ring, for its count, and in a rosette, for a mark. */
  centre: (PlatePoint & { r: number }) | null;
  /** The moon at a place of the ring (`moonOfCase`). Null with no ring, or when a mark is many cases. */
  moonAt: (index: number) => (PlatePoint & { r: number; turn: number }) | null;
  /** The height of the limit. */
  limit: { y: number } | null;
  /** A place on the front line, at a part of the time from 0 to 1, and how the line leans there. */
  frontAt: (part: number) => (PlatePoint & { angle: number }) | null;
};

const NONE: PlatePoints = {
  centre: null,
  moonAt: () => null,
  limit: null,
  frontAt: () => null,
};

export function platePoints(picture: PlatePicture, frame: PlateFrame): PlatePoints {
  switch (picture.kind) {
    case "ring": {
      const form = ringForm(picture, frame);
      return {
        ...NONE,
        centre: { ...form.centre, r: form.inner },
        moonAt: (index) => (form.isMark(index) ? { ...form.markAt(index), r: form.r } : null),
      };
    }
    case "hills":
      return onSeries(isSea(picture) ? seaForm(picture, frame) : mountainsForm(picture, frame));
    case "plain": {
      const { limitY } = calmForm(picture, frame);
      return { ...NONE, limit: limitY === null ? null : { y: limitY } };
    }
    case "rosette": {
      const { centre, radius } = rosetteForm(picture, frame);
      return { ...NONE, centre: { ...centre, r: radius * 0.31 } };
    }
    default:
      return NONE;
  }
}

function onSeries({ series, window, width, limitY }: SeriesForm): PlatePoints {
  return {
    ...NONE,
    limit: limitY === null ? null : { y: limitY },
    frontAt(part) {
      const x = window.x + clamp(part) * width;
      const angle = Math.atan2(series.yAt(x + 5) - series.yAt(x - 5), 10);
      return { x, y: series.yAt(x), angle };
    },
  };
}
