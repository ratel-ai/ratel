import { calmForm, type PlainPicture } from "./forms";
import { fadeOf, type PlateFrame, quietOf } from "./frame";
import { Lines } from "./lines";
import { drawLimit, type Plate, STILL } from "./plate";
import { drawAir, drawMoon, drawWater } from "./water";

/** Nothing to draw where a picture was to come: calm water, with the limit when the card has one. */
export function calmPlate(picture: PlainPicture, frame: PlateFrame): Plate {
  const { window, base, limitY } = calmForm(picture, frame);
  const { x, y, w, h } = window;
  const r = Math.min(w * 0.095, h * 0.115);
  const moon = { x: x + w * (frame.place === "side" ? 0.36 : 0.32), y: base - r * 0.86, r };
  const lines = new Lines();
  drawAir(lines, window, { top: base - h * 0.27, low: base - h * 0.05, salt: 7, clear: moon });
  drawMoon(lines, moon, base);
  drawWater(lines, { window, horizon: base, floor: y + h }, moon);
  const limit = new Lines();
  if (limitY !== null) drawLimit(limit, window, limitY, frame);
  return {
    setting: {
      window,
      fade: fadeOf(frame, window, { bottom: 74, arc: 12, rag: 44 }),
      quiet: quietOf(frame),
      finest: 2.6,
      madeFor: "light",
      peaks: false,
    },
    focus: moon,
    layers: () => [lines, limit],
    ...STILL,
  };
}
