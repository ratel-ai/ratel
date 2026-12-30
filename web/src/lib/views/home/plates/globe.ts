import { type Lines, rankOf } from "./lines";
import { chance, smooth } from "./noise";

/**
 * A globe, engraved with the parallels of a tilted axis. The lines come together at its edge, so the
 * disc looks round. It has no outline: the lines stop in points, and the paper makes the edge.
 */

export type Globe = {
  x: number;
  y: number;
  r: number;
  /** The room between two lines at the middle. */
  gap: number;
  /** The light at a point: x and y from -1 to 1, y goes up, z goes toward the eye. */
  lightAt: (x: number, y: number, z: number) => number;
  tilt?: number;
  roll?: number;
  /** The length of a step along a line, in px. */
  step?: number;
  salt?: number;
  hold?: number;
  /** Tapers a line at a place of the picture, such as behind a mountain. */
  keepAt?: (x: number, y: number) => number;
};

export function engraveGlobe(lines: Lines, globe: Globe): void {
  const { x: atX, y: atY, r, gap, lightAt, tilt = 0.3, roll = -0.45 } = globe;
  const { step = 4, salt = 9, hold = 0, keepAt } = globe;
  const between = gap / r;
  const count = Math.floor(Math.PI / between);
  const [cosT, sinT] = [Math.cos(tilt), Math.sin(tilt)];
  const [cosR, sinR] = [Math.cos(roll), Math.sin(roll)];
  const start = -Math.PI / 2 + (Math.PI - (count - 1) * between) / 2;
  for (let k = 0; k < count; k++) {
    const phi = start + k * between;
    const [cosP, sinP] = [Math.cos(phi), Math.sin(phi)];
    // How far around the globe this parallel is in view.
    const limit = (-sinP * sinT) / Math.max(1e-6, cosP * cosT);
    if (limit >= 1) continue;
    const reach = limit <= -1 ? Math.PI : Math.acos(limit);
    const steps = Math.max(8, Math.round((reach * 2 * cosP * r) / step));
    lines.begin("tone", "tone", {
      rank: rankOf(k - (count >> 1)),
      seed: chance(k, salt),
      hold,
      isTrue: true,
    });
    for (let i = 0; i <= steps; i++) {
      const lambda = -reach + (2 * reach * i) / steps;
      const [cosL, sinL] = [Math.cos(lambda), Math.sin(lambda)];
      const gx = cosP * sinL;
      const gy = sinP * cosT - cosP * cosL * sinT;
      const gz = sinP * sinT + cosP * cosL * cosT;
      const [alongX, alongY] = [cosP * cosL, cosP * sinL * sinT];
      const [acrossX, acrossY] = [-sinP * sinL, cosP * cosT + sinP * cosL * sinT];
      const room =
        (Math.abs(alongX * acrossY - alongY * acrossX) /
          Math.max(1e-4, Math.hypot(alongX, alongY))) *
        gap;
      const [x, y] = [gx * cosR - gy * sinR, gx * sinR + gy * cosR];
      const [px, py] = [atX + x * r, atY - y * r];
      const keep = smooth(0, 0.2, gz) * (keepAt ? keepAt(px, py) : 1);
      lines.add(px, py, room, lightAt(x, y, gz), keep);
    }
    lines.end();
  }
}
