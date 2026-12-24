import { mix } from "./collections";

/**
 * The floor on the screen. A point of the world has two places on the floor and a height: u goes
 * down to the right, v goes down to the left, z goes up. The camera turns and tilts between the
 * view from the side (`flat` 0: both axes have a slope of 1:2) and the view from above (`flat` 1:
 * u is horizontal, v is vertical, and a height has no size).
 */

export interface Point {
  x: number;
  y: number;
}

export interface FloorPoint {
  u: number;
  v: number;
}

/** What one step of u, of v and of z is on the screen. */
export interface Axes {
  ux: number;
  uy: number;
  vx: number;
  vy: number;
  z: number;
  flat: number;
  zoom: number;
}

const SIDE = { turn: Math.PI / 4, tilt: Math.PI / 6 } as const;
/** With this size, one step along an axis is 1 px long in both views. */
const SIZE = Math.sqrt(1.6);

export function axesAt(flat: number, zoom = 1): Axes {
  const turn = SIDE.turn * (1 - flat);
  const tilt = mix(SIDE.tilt, Math.PI / 2, flat);
  const size = mix(SIZE, 1, flat) * zoom;
  const [cos, sin, high] = [Math.cos(turn) * size, Math.sin(turn) * size, Math.sin(tilt)];
  return {
    ux: cos,
    uy: sin * high,
    vx: -sin,
    vy: cos * high,
    z: (Math.cos(tilt) / Math.cos(SIDE.tilt)) * zoom,
    flat,
    zoom,
  };
}

export function onScreen({ ux, uy, vx, vy, z: up }: Axes, u: number, v: number, z = 0): Point {
  return { x: u * ux + v * vx, y: u * uy + v * vy - z * up };
}

export function onFloor({ ux, uy, vx, vy }: Axes, x: number, y: number): FloorPoint {
  const area = ux * vy - vx * uy;
  return { u: (x * vy - y * vx) / area, v: (y * ux - x * uy) / area };
}

/** The first four numbers of an SVG matrix for a picture that lies on the floor. */
export function matrixOf({ ux, uy, vx, vy }: Axes, scale = 1): string {
  return [ux, uy, vx, vy].map((value) => fourDecimals(value * scale)).join(" ");
}

/** A line of 1,000 px stays exact to 0.1 px. */
export const fourDecimals = (value: number): number => Math.round(value * 10_000) / 10_000;
