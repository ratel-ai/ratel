import type { WordWidths } from "./names";
import type { PlannedPart } from "./plan";
import { layPlate, type PlateFloor } from "./plate-floor";
import type { Axes } from "./project";
import { BLOCK, PLATE } from "./sizes";
import { type Corner, streetOf, turning } from "./street";

/**
 * Where a part of the map stands on the floor in the view from the side. Each part has its own
 * floor, with its first block at 0, 0: `first-view.ts` puts the parts next to each other, and
 * `above.ts` makes the view from above of these places.
 */

export interface Plate {
  id: string;
  title: string;
  clients: boolean;
  u: number;
  v: number;
  w: number;
  d: number;
}

export interface Block {
  id: string;
  /** The middle of its ground. */
  u: number;
  v: number;
  z: number;
  side: number;
  high: number;
  last: boolean;
  /** The side of its name. */
  hangs: "left" | "right";
  /** From above: the way to the left edge of its plate, and how far the lines under its name go up. */
  rim: number;
  under: number;
}

export interface PlacedLine {
  id: string;
  from: string;
  to: string;
  width: number;
  corners: Corner[];
  /** The plate where it goes down to the floor, after its corner number `leaves`. Null: it stays on its plate. */
  drop: Plate | null;
  leaves: number;
  /** The plate where it goes up again, after its corner number `enters`. */
  rise: Plate | null;
  enters: number;
}

export interface Places {
  plates: Plate[];
  blocks: Block[];
  lines: PlacedLine[];
}

export type Words = ReadonlyMap<string, WordWidths>;

export function placesOf(part: PlannedPart, words: Words, axes: Axes): Places {
  const laid = part.plates.map((plate) => layPlate(plate, part.routes, words, axes));
  const edge = laid.length === 0 ? 0 : Math.max(...laid.map(({ plate }) => plate.u + plate.w));
  // The plates stand one after the other along the street, and all have the same edge at the street.
  laid.forEach((one, at) => {
    const before = laid[at - 1]?.plate;
    const down = before ? before.v + before.d + PLATE.apart - one.plate.v : 0;
    move(one, edge - one.plate.u - one.plate.w, down);
  });

  const exits = new Map(laid.flatMap((one) => [...one.exits]));
  const entries = new Map(laid.flatMap((one) => [...one.entries]));
  const wires = part.routes.flatMap((route) => {
    const from = exits.get(route.id)?.at(-1);
    if (!from) return [];
    return turning({
      id: route.id,
      v: from.v,
      arrive: entries.get(route.id)?.[0]?.v ?? from.v,
      width: route.width,
      bundle: route.from,
      to: route.into === "last" ? route.to : null,
    });
  });
  const { side, high } = BLOCK.last;
  const lasts = part.lasts.map((id) => ({ id, half: side / 2, high }));
  const street = streetOf(wires, lasts, edge);

  const plateOf = new Map(
    laid.flatMap(({ plate, blocks }) => [...blocks.keys()].map((id) => [id, plate] as const)),
  );
  const inner = new Map(laid.flatMap((one) => [...one.inner]));
  return {
    plates: laid.map(({ plate }) => plate),
    blocks: [
      ...laid.flatMap(({ blocks }) => [...blocks.values()]),
      ...[...street.lasts].map(
        ([id, { u, v }]): Block => ({
          id,
          u,
          v,
          z: 0,
          side,
          high,
          last: true,
          hangs: "right",
          rim: 0,
          under: 0,
        }),
      ),
    ],
    lines: part.routes.map(({ id, from, to, width }) => {
      const line = { id, from, to, width };
      const own = inner.get(id);
      if (own) return { ...line, corners: own, drop: null, leaves: 0, rise: null, enters: 0 };
      const [exit, way, entry] = [exits.get(id)!, street.ways.get(id)!, entries.get(id)];
      return {
        ...line,
        corners: [...exit, ...way, ...(entry ?? [])],
        drop: plateOf.get(from)!,
        leaves: exit.length - 1,
        rise: entry ? plateOf.get(to)! : null,
        enters: exit.length + way.length - 1,
      };
    }),
  };
}

/** The pieces of a line: on its plate, on the floor, on another plate, and where it goes down or up. */
export function piecesOf({ corners, drop, leaves, rise, enters }: PlacedLine): {
  first: Corner[];
  floor: Corner[] | null;
  second: Corner[] | null;
  falls: Corner[];
} {
  if (!drop) return { first: corners, floor: null, second: null, falls: [] };
  const down = onEdge(drop, corners[leaves]!);
  const first = [...corners.slice(0, leaves + 1), down];
  if (!rise)
    return { first, floor: [down, ...corners.slice(leaves + 1)], second: null, falls: [down] };
  const up = onEdge(rise, corners[enters + 1]!);
  return {
    first,
    floor: [down, ...corners.slice(leaves + 1, enters + 1), up],
    second: [up, ...corners.slice(enters + 1)],
    falls: [down, up],
  };
}

// — Helpers ——————————————————————————————————————————————————————————————————

const onEdge = ({ u, w }: Plate, { v }: Corner): Corner => ({ u: u + w, v, bend: 0 });

/** Moves a plate with all that is on it. */
function move({ plate, blocks, inner, exits, entries }: PlateFloor, du: number, dv: number): void {
  const corners = [inner, exits, entries].flatMap((lines) => [...lines.values()].flat());
  for (const one of [plate, ...blocks.values(), ...corners]) {
    one.u += du;
    one.v += dv;
  }
}
