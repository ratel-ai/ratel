/** Small sources of irregular form. Each one is the same on every load. */

const SIZE = 256;

export type Noise = (x: number, y?: number) => number;

export const clamp = (value: number, low = 0, high = 1) => Math.min(high, Math.max(low, value));

export const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** 0 at `from`, 1 at `to`, eased between them; they can be in either order. */
export function smooth(from: number, to: number, value: number): number {
  const t = clamp((value - from) / (to - from));
  return t * t * (3 - 2 * t);
}

/** Smooth noise from about -1 to 1. */
export function createNoise(seed: number): Noise {
  const order = new Uint8Array(SIZE * 2);
  const pushX = new Float64Array(SIZE * 2);
  const pushY = new Float64Array(SIZE * 2);
  const random = seeded(seed);
  for (let i = 0; i < SIZE; i++) order[i] = i;
  for (let i = SIZE - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const kept = order[i] as number;
    order[i] = order[j] as number;
    order[j] = kept;
  }
  for (let i = 0; i < SIZE; i++) {
    const turn = random() * Math.PI * 2;
    order[i + SIZE] = order[i] as number;
    pushX[i] = pushX[i + SIZE] = Math.cos(turn);
    pushY[i] = pushY[i + SIZE] = Math.sin(turn);
  }
  const at = (list: Uint8Array | Float64Array, index: number) => list[index] as number;
  return (x, y = 0) => {
    const [cellX, cellY] = [Math.floor(x), Math.floor(y)];
    const [fx, fy] = [x - cellX, y - cellY];
    const iy = cellY & 255;
    const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
    const v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
    const a = at(order, cellX & 255) + iy;
    const b = at(order, (cellX & 255) + 1) + iy;
    const [aa, ab, ba, bb] = [at(order, a), at(order, a + 1), at(order, b), at(order, b + 1)];
    const n00 = at(pushX, aa) * fx + at(pushY, aa) * fy;
    const n10 = at(pushX, ba) * (fx - 1) + at(pushY, ba) * fy;
    const n01 = at(pushX, ab) * fx + at(pushY, ab) * (fy - 1);
    const n11 = at(pushX, bb) * (fx - 1) + at(pushY, bb) * (fy - 1);
    return mix(mix(n00, n10, u), mix(n01, n11, u), v) * 1.5;
  };
}

/** Two layers of noise, the second one finer and weaker. */
export const twice = (noise: Noise, x: number, y: number) =>
  (noise(x, y) + noise(x * 2.03, (y + 17.3) * 2.03) * 0.5) / 1.5;

/** One random number from 0 to 1 for a whole number. */
export function chance(index: number, salt = 0): number {
  let mixed = Math.imul(index + 1, 0x9e3779b1) ^ Math.imul(salt + 1, 0x85ebca6b);
  mixed = Math.imul(mixed ^ (mixed >>> 15), 0x2c1b3c6d);
  mixed = Math.imul(mixed ^ (mixed >>> 12), 0x297a2d39);
  return ((mixed ^ (mixed >>> 15)) >>> 0) / 4294967296;
}

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}
