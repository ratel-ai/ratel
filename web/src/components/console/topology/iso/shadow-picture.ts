/**
 * Soft shadows as pictures. The browser calculates each blur one time; after that a shadow is a
 * picture that lies on the floor, and the camera only moves and turns it.
 */

/** A blur becomes invisible at this many times its radius. */
const REACH = 3;
/** Blocks of one size use one picture. */
const known = new Map<string, string>();
/** Plates have many sizes: a picture that is this many sizes old goes away. */
const MOST = 60;

export interface ShadowPicture {
  href: string;
  width: number;
  height: number;
}

/**
 * The shadow of a slab around 0, 0. `soft` is the radius of the blur in steps on the floor, `scale`
 * the px of the picture for each step. Null where there is no canvas.
 */
export function shadowPicture(
  w: number,
  d: number,
  r: number,
  soft: number,
  scale: number,
): ShadowPicture | null {
  const [width, height] = [w + 2 * soft * REACH, d + 2 * soft * REACH];
  const key = [w, d, r, soft, scale].join();
  const href = known.get(key) ?? drawn(w, d, r, soft, scale);
  if (href === null) return null;
  known.set(key, href);
  if (known.size > MOST) known.delete(known.keys().next().value ?? key);
  return { href, width, height };
}

function drawn(w: number, d: number, r: number, soft: number, scale: number): string | null {
  const room = soft * REACH;
  const [wide, high] = [w + 2 * room, d + 2 * room];
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(wide * scale);
  canvas.height = Math.ceil(high * scale);
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.scale(canvas.width / wide, canvas.height / high);
  // The form itself stays outside of the picture: only its shadow falls into it. It is black, as on
  // the dark floor each other colour is a glow.
  const away = wide + 100;
  context.shadowColor = "black";
  context.shadowBlur = soft * 2 * scale;
  context.shadowOffsetX = (away * canvas.width) / wide;
  context.fillStyle = "black";
  context.beginPath();
  context.roundRect(room - away, room, w, d, r);
  context.fill();
  return canvas.toDataURL("image/png");
}
