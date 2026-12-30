/**
 * A tile of fine noise, for the paper and for the light on the page: it gives the paper a tooth, and
 * it breaks the steps that a dark gradient shows on a screen of 8 bits. Made one time in the browser:
 * as a file it would be larger than the deck.
 */
const SIDE = 160;
/** The noise is light or dark by this much at most, of 255. */
const STRENGTH = 15;

export function makeGrain(): void {
  const { style } = document.documentElement;
  if (style.getPropertyValue("--deck-grain")) return;
  const canvas = document.createElement("canvas");
  canvas.width = SIDE;
  canvas.height = SIDE;
  const pen = canvas.getContext("2d");
  if (!pen) return;
  const image = pen.createImageData(SIDE, SIDE);
  let seed = SIDE;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  for (let at = 0; at < image.data.length; at += 4) {
    image.data.fill(random() > 0.5 ? 255 : 0, at, at + 3);
    image.data[at + 3] = Math.round(random() * STRENGTH);
  }
  pen.putImageData(image, 0, 0);
  // Two pixels of the screen for each one of the tile would look like dirt: half its size.
  style.setProperty("--deck-grain", `url(${canvas.toDataURL()}) 0 0 / ${SIDE / 2}px ${SIDE / 2}px`);
}
