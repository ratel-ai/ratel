import { grouped } from "./collections";
import { nameAt } from "./names";
import type { Block, Plate, Words } from "./places";
import type { PlannedPlate, Route, Seat } from "./plan";
import { type Axes, onFloor } from "./project";
import { BLOCK, GAP_ROOM, LANE, LINE, PITCH, PLATE, ROOM, TITLE } from "./sizes";
import { type Corner, cornersOf, gapBetween, giveTracks, type Turning, turning } from "./street";

/** One plate with its blocks and the lines on it. Its first block is at 0, 0. */
export interface PlateFloor {
  plate: Plate;
  blocks: Map<string, Block>;
  /** The lines between two of its blocks. */
  inner: Map<string, Corner[]>;
  /** The lines to the street, until their last corner on the plate. */
  exits: Map<string, Corner[]>;
  /** The lines that come from the street to a block. */
  entries: Map<string, Corner[]>;
}

/** A name on a plate has this distance from the edge of the plate, in px. */
const INSIDE = 10;
const HALF = BLOCK.system.side / 2;
/** The name of a plate is cut where it is longer than its plate, and longer than this many letters. */
const TITLE_MIN = 20;

export function layPlate(
  plate: PlannedPlate,
  routes: readonly Route[],
  words: Words,
  axes: Axes,
): PlateFloor {
  const [pitch, pad] = plate.clients ? [PITCH.clients, PLATE.narrow] : [PITCH.systems, PLATE.pad];
  const seats = new Map(plate.seats.map((seat) => [seat.id, seat]));
  const own = routes.filter(({ from, to }) => seats.has(from) || seats.has(to));
  const { ends, fronts } = lanesOf(plate, seats, own);

  const rows = [0];
  for (let row = 1; row < plate.rows; row += 1)
    rows.push(rows[row - 1]! + pitch + Math.max(0, fronts[row - 1]! - LANE.free));
  const blocks = new Map(
    plate.seats.map(({ id, column, row }): [string, Block] => [
      id,
      {
        id,
        u: column * PITCH.column,
        v: rows[row]!,
        z: PLATE.high,
        side: BLOCK.system.side,
        high: BLOCK.system.high,
        last: false,
        hangs: column === 0 ? "left" : "right",
        rim: 0,
        under: 0,
      },
    ]),
  );

  const ports = portsOf(own, seats);
  const inner = new Map<string, Corner[]>();
  const exits = new Map<string, Corner[]>();
  const entries = new Map<string, Corner[]>();
  /** The lines that turn between two columns, by the column before the gap. */
  const gaps = new Map<number, { wire: Turning; before: Corner[]; after: Corner[] }[]>();
  const inGap = (column: number, wire: Turning, before: Corner[], after: Corner[]) =>
    gaps.set(column, [...(gaps.get(column) ?? []), { wire, before, after }]);

  for (const route of own) {
    const [a, b] = [blocks.get(route.from), blocks.get(route.to)];
    const right = a && point(a.u, a.v + (ports.right.get(route.id) ?? 0));
    const left = b && point(b.u, b.v + (ports.left.get(route.id) ?? 0));
    const [out, into] = [ends.get(`${route.id} out`), ends.get(`${route.id} in`)];
    const { id, width, from: bundle } = route;
    if (route.into === "block" && right && left) {
      if (route.out === "row") inner.set(id, [right, left]);
      else
        inGap(
          seats.get(route.from)!.column,
          turning({ id, v: right.v, arrive: left.v, width, bundle, to: route.to }),
          [right],
          [left],
        );
    } else if (route.out === "around" && a && b && out && into) {
      const [before, after] = [lane(a, out), lane(b, into).reverse()];
      if (a.v === b.v) inner.set(id, [...before, ...after]);
      else
        inGap(
          gapNextTo(seats.get(route.from)!, seats.get(route.to)!),
          turning({
            id,
            v: before[1]!.v,
            arrive: after[0]!.v,
            width,
            bundle: `around ${id}`,
            to: b.u > a.u ? route.to : null,
          }),
          before,
          after,
        );
    } else {
      if (a) exits.set(id, route.out === "row" ? [right!] : lane(a, out!));
      if (b) entries.set(id, lane(b, into!).reverse());
    }
  }

  let gapEnd = 0;
  for (const [column, turns] of gaps) {
    // They stand in the middle of the space between the columns.
    const wide = giveTracks(
      turns.map(({ wire }) => wire),
      0,
    );
    const fit = Math.min(1, GAP_ROOM / wide);
    const middle = column * PITCH.column + PITCH.column / 2;
    gapEnd = Math.max(gapEnd, middle + (wide * fit) / 2);
    for (const { wire, before, after } of turns) {
      wire.track = middle + (wire.track - wide / 2) * fit;
      const corners = wire.v === wire.arrive ? [] : cornersOf(wire);
      inner.set(wire.id, softened([...before, ...corners, ...after]));
    }
  }
  const front = rows.at(-1)! + Math.max(pad, fronts.at(-1)! + LANE.away);
  return {
    plate: plateAround(plate, [...blocks.values()], pad, { front, gapEnd }, words, axes),
    blocks,
    inner,
    exits,
    entries,
  };
}

/** Two bends on a short piece of a line share its length. */
export function softened(corners: readonly Corner[]): Corner[] {
  const long = corners
    .slice(1)
    .map((corner, at) => Math.hypot(corner.u - corners[at]!.u, corner.v - corners[at]!.v));
  return corners.map((corner, at) => {
    if (!corner.bend) return corner;
    const fit = [at - 1, at].map((piece) => {
      const both = corners[piece]!.bend + corners[piece + 1]!.bend;
      return both > long[piece]! ? (corner.bend * long[piece]!) / both : corner.bend;
    });
    return { ...corner, bend: Math.min(...fit) };
  });
}

// — Helpers ——————————————————————————————————————————————————————————————————

const point = (u: number, v: number): Corner => ({ u, v, bend: 0 });

/** The column before the gap where a line turns from one row to another one. */
function gapNextTo(from: Seat, to: Seat): number {
  if (to.column > from.column) return to.column - 1;
  if (to.column < from.column) return to.column;
  return Math.max(0, to.column - 1);
}

/** The end of a lane at a block: where it leaves the front of the block, and how far in front it lies. */
interface LaneEnd {
  port: number;
  away: number;
  bend: number;
}

/** A line in front of its block: out of the block along v, and then along u. */
const lane = ({ u, v }: Block, { port, away, bend }: LaneEnd): Corner[] => [
  point(u + port, v),
  { u: u + port, v: v + away, bend },
];

/**
 * The lanes in front of each row. The lane of the last block of a row is the nearest one, and the
 * lines of one block lie around each other. `fronts` is how far the lanes of a row go to the front.
 */
function lanesOf(
  plate: PlannedPlate,
  seats: ReadonlyMap<string, Seat>,
  routes: readonly Route[],
): { ends: Map<string, LaneEnd>; fronts: number[] } {
  interface Lane {
    seat: Seat;
    aim: number;
    width: number;
    away: number;
    /** Its ends at a block, and the side where the line goes away from it. */
    ends: { key: string; seat: Seat; toRight: boolean }[];
  }
  const rows: Lane[][] = Array.from({ length: plate.rows }, () => []);
  const add = (ends: Lane["ends"], aim: number, width: number) => {
    const seat = ends.reduce((a, b) => (b.seat.column > a.seat.column ? b : a)).seat;
    rows[seat.row]!.push({ seat, aim, width, away: 0, ends });
  };
  for (const { id, from, to, out, into, width, start, aim } of routes) {
    const [a, b] = [seats.get(from), seats.get(to)];
    if (out === "around" && a && b) {
      const gap = gapNextTo(a, b);
      const leaves = { key: `${id} out`, seat: a, toRight: gap >= a.column };
      const comes = { key: `${id} in`, seat: b, toRight: gap >= b.column };
      if (a.row === b.row) {
        const right = b.column > a.column;
        add(
          [
            { ...leaves, toRight: right },
            { ...comes, toRight: !right },
          ],
          aim,
          width,
        );
      } else {
        add([leaves], aim, width);
        add([comes], start, width);
      }
      continue;
    }
    if (out === "lane" && a) add([{ key: `${id} out`, seat: a, toRight: true }], aim, width);
    if (into === "lane" && b) add([{ key: `${id} in`, seat: b, toRight: true }], start, width);
  }
  const ends = new Map<string, LaneEnd>();
  const fronts = rows.map((row) => {
    let away = HALF + LANE.away;
    row.sort((a, b) => b.seat.column - a.seat.column || a.aim - b.aim);
    for (const one of row) {
      one.away = away + one.width / 2;
      away += one.width + LINE.gap;
    }
    const fronting = row.flatMap((one) => one.ends.map((end) => ({ ...end, lane: one })));
    for (const own of grouped(fronting, ({ seat }) => seat.id).values()) {
      const widths = own.map((end) => end.lane.width);
      const gap = gapBetween(widths, BLOCK.system.side);
      const half = spanOf(widths, gap) / 2;
      // The nearest lane has the outer port, at the side where its line goes.
      for (const side of [1, -1]) {
        let [from, bend] = [0, 0];
        for (const { key, lane: one } of own.filter((end) => end.toRight === side > 0)) {
          if (from === 0) bend = LANE.bend;
          else bend += one.width / 2;
          ends.set(key, { port: side * (half - from - one.width / 2), away: one.away, bend });
          from += one.width + gap;
          bend += one.width / 2 + LINE.gap;
        }
      }
    }
    return row.length > 0 ? away - LINE.gap : 0;
  });
  return { ends, fronts };
}

/** Where a line leaves its block at the right, and where it arrives at the left: from the middle. */
function portsOf(
  routes: readonly Route[],
  seats: ReadonlyMap<string, Seat>,
): { right: Map<string, number>; left: Map<string, number> } {
  const right = new Map<string, number>();
  const left = new Map<string, number>();
  const leaving = routes.filter(
    ({ from, out }) => (out === "row" || out === "steps") && seats.has(from),
  );
  for (const own of grouped(leaving, ({ from }) => from).values())
    spread(
      own.sort((a, b) => a.aim - b.aim),
      right,
    );
  const coming = routes.filter(({ into }) => into === "block");
  for (const own of grouped(coming, ({ to }) => to).values()) {
    spread(
      own.sort((a, b) => a.start - b.start),
      left,
    );
    // The line of the same row is straight, so it arrives where it left. The others stay next to it.
    const straight = own.find(({ out }) => out === "row");
    if (!straight) continue;
    const beside = leaving.filter(({ from }) => from === straight.from);
    const apart = () => right.get(straight.id)! - left.get(straight.id)!;
    move(left, own, apart());
    // A full side has no room for all of it, so the lines of the first block come nearer too.
    move(right, beside, -apart());
    left.set(straight.id, right.get(straight.id)!);
  }
  return { right, left };
}

/** Moves the lines at one side of a block together, as far as the side goes. */
function move(ports: Map<string, number>, routes: readonly Route[], by: number): void {
  const half = BLOCK.system.side / 2;
  const least = Math.min(...routes.map(({ id, width }) => ports.get(id)! - width / 2));
  const most = Math.max(...routes.map(({ id, width }) => ports.get(id)! + width / 2));
  const shift =
    by > 0 ? Math.min(by, Math.max(0, half - most)) : Math.max(by, Math.min(0, -half - least));
  for (const { id } of routes) ports.set(id, ports.get(id)! + shift);
}

function spread(routes: readonly Route[], ports: Map<string, number>): void {
  const widths = routes.map((route) => route.width);
  const gap = gapBetween(widths, ROOM.system);
  let at = -spanOf(widths, gap) / 2;
  for (const { id, width } of routes) {
    ports.set(id, at + width / 2);
    at += width + gap;
  }
}

/** How wide lines are side by side. */
const spanOf = (widths: readonly number[], gap: number): number =>
  widths.reduce((total, width) => total + width + gap, -gap);

/** A plate lies around its blocks, the lines between them, and the names at the right of them. */
function plateAround(
  { id, title, clients }: PlannedPlate,
  blocks: readonly Block[],
  pad: number,
  { front, gapEnd }: { front: number; gapEnd: number },
  words: Words,
  axes: Axes,
): Plate {
  const left = Math.min(...blocks.map((block) => block.u)) - pad;
  let right = Math.max(...blocks.map((block) => block.u), gapEnd - pad / 2) + pad;
  let back = Math.min(...blocks.map((block) => block.v)) - pad;
  for (const block of blocks) {
    if (block.hangs !== "right") continue;
    for (const { x, y, w, h } of nameAt(block, words.get(block.id)!, axes).rows) {
      // The two right corners of a word are the ones that come near to the edges of the plate.
      right = Math.max(right, onFloor(axes, x + w + INSIDE, y + h + block.z * axes.z).u);
      back = Math.min(back, onFloor(axes, x + w + INSIDE, y + block.z * axes.z).v);
    }
  }
  const letters = Math.max(TITLE_MIN, Math.floor((right - left) / (TITLE.size / 2)));
  const cut = title.length > letters ? `${title.slice(0, letters - 1)}…` : title;
  return { id, title: cut, clients, u: left, v: back, w: right - left, d: front - back };
}
