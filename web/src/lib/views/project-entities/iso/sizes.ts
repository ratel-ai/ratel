/** The sizes of the map, in steps on its floor. At a zoom of 1, one step along an axis is 1 px long. */

/** A block: its side and its height, and the radius of its corners as a share of the side. */
export const BLOCK = {
  system: { side: 34, high: 15 },
  last: { side: 52, high: 22 },
  corner: 0.29,
} as const;

/** A plate: its height, the radius of its corners, the space around its blocks and to the next plate. */
export const PLATE = { high: 7, corner: 24, pad: 46, narrow: 38, apart: 66 } as const;

/** From a row to the next one, from a column to the next one, and from a last system to the next one. */
export const PITCH = { clients: 88, systems: 104, column: 160, last: 112 } as const;

/** The name of a plate on the floor: its size, and its place next to the front edge. */
export const TITLE = { size: 16, away: 21, in: 6 } as const;

/** A line on the floor: its least width and what the busiest one adds, the gap to the next one, and the thinnest. */
export const LINE = { least: 1.4, more: 10.4, gap: 2, thin: 1 } as const;

/** The most room for all lines at one side of a system, and at a last system. */
export const ROOM = { system: 26, last: 54 } as const;

/** The street: its distance from the plates, the radii of its bends with the smallest one, and the straight way to a last system. */
export const STREET = { away: 26, bend: 15, least: 12, most: 60, straight: 10 } as const;

/**
 * The lanes in front of a row, for the lines that go past its other blocks: their distance from the
 * blocks, the radius of the nearest one, and how much of them fits between two rows as they are.
 */
export const LANE = { away: 15, bend: 12, free: 8 } as const;

/** The most room for the lines that turn between two columns. */
export const GAP_ROOM = 110;
