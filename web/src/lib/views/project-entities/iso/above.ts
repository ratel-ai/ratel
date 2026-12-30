import { type Goal, withoutKinks } from "./arrivals";
import { clamp, grouped, mix } from "./collections";
import { FREE, ROW } from "./names";
import type { Block, PlacedLine, Places, Plate, Words } from "./places";
import { softened } from "./plate-floor";
import { BLOCK, PLATE } from "./sizes";

/**
 * The same map, seen from above. The view from the side decides who stands next to whom, and this
 * one changes only the distances. From above a row has its full height on the screen, so the rows
 * come nearer to each other. A name stands on its line, so its column becomes wide enough for it.
 */

/** The least distance between two rows. */
const ROW_PITCH = 74;
/** From a name to the edge of its plate and to what is behind it, and to the next block of its row, in px. */
const INSIDE = 12;
const NEXT = 4;
/** Around a row the distances stay as they are: its block and the lines of a bundle stand there. */
const NEAR = BLOCK.last.side / 2;
/** A thin line and a line up to this width have their names at the same height, so the names look even. */
const UNDER = 5;
const HALF = BLOCK.system.side / 2;
/** How far a name goes up from its row at the smallest first view. */
const BAND = 60;

/** `rowsOf` is how many rows the name of a system shows at this zoom. */
export function aboveOf(
  { plates, blocks, lines }: Places,
  words: Words,
  zoom: number,
  rowsOf: (id: string) => number,
): Places {
  if (plates.length === 0) return { plates, blocks, lines };
  const seated = blocks.filter((block) => !block.last);
  const lasts = blocks.filter((block) => block.last);
  const homes = new Map(seated.map((block) => [block.id, homeOf(plates, block)]));
  const under = underLines(blocks, lines);
  const rows = placedRows(seated, homes, lines, zoom, (block) => {
    if (block.hangs === "left") return HALF;
    const letters = rowsOf(block.id) * ROW.name - ROW.above - ROW.below;
    return under.get(block.id)! + (FREE.line + letters) / zoom;
  });
  const downOf = lastsOn(rows, blocks, lines);
  keepApart(rows, lasts, downOf, zoom);
  const down = (v: number) => along(rows, v);

  const wideOf = ({ id }: Block) => {
    const { name, value } = words.get(id)!;
    return rowsOf(id) > 1 ? Math.max(name, value) : name;
  };
  const shifts = new Map(
    plates.map((plate) => {
      const own = seated.filter((block) => homes.get(block.id) === plate);
      return [plate, columnShifts(own, lines, wideOf, zoom)];
    }),
  );
  // The plates become wider at the street for the names on the lines, and all that stands behind
  // them goes with them.
  const edge = Math.max(...plates.map(({ u, w }) => u + w));
  const more = Math.max(
    0,
    ...seated
      .filter((block) => block.hangs === "right")
      .map((block) => {
        const shift = shifts.get(homes.get(block.id)!)!(block.u);
        const at = block.u + shift;
        const right = at + HALF + (FREE.block + wideOf(block) + INSIDE) / zoom;
        return Math.max(right, shift > 0 ? at + PLATE.pad : right) - edge;
      }),
  );
  const named = new Set(
    seated.flatMap((block) => (block.hangs === "right" ? [homes.get(block.id)!] : [])),
  );
  const placedPlates = plates.map((plate) => {
    const own = rows.filter((row) => row.plate === plate);
    const [first, last] = [own[0]!, own.at(-1)!];
    const back = first.to - backOf(first, zoom);
    const front = last.to + plate.v + plate.d - last.v;
    return {
      ...plate,
      u: named.has(plate) ? plate.u : plate.u + more,
      w: named.has(plate) ? plate.w + more : plate.w,
      v: back,
      d: front - back,
    };
  });
  /** How far a place on a plate goes to the right. */
  const across = (plate: Plate, u: number) => (named.has(plate) ? shifts.get(plate)!(u) : more);
  const placedBlocks = [
    ...seated.map((block) => {
      const home = homes.get(block.id)!;
      const u = block.u + across(home, block.u);
      const rim = u - placedPlates[plates.indexOf(home)]!.u;
      return { ...block, u, v: down(block.v), rim, under: under.get(block.id)! };
    }),
    ...lasts.map((block) => ({
      ...block,
      u: block.u + more,
      v: downOf(block),
      under: under.get(block.id)!,
    })),
  ];

  // The ends of a line go with its blocks, so the lines of a bundle keep their distances.
  const before = new Map(blocks.map((block) => [block.id, block]));
  const after = new Map(placedBlocks.map((block) => [block.id, block]));
  const placedLines = lines.map((line) => {
    const { length } = line.corners;
    const [out, into] = [line.corners[1]!, line.corners.at(-2)!];
    const corners = line.corners.map((corner, at) => {
      const id = at < length / 2 ? line.from : line.to;
      const home = homes.get(id);
      const inStreet = corner.u >= edge || !home;
      // The two ends of a line, and a lane up to its turn, go with the block they belong to.
      const end = at <= 1 || at >= length - 2;
      const inLane = corner.v === (at < length / 2 ? out : into).v;
      return {
        ...corner,
        u: corner.u + (inStreet ? more : across(home, corner.u)),
        v: end || inLane ? corner.v + after.get(id)!.v - before.get(id)!.v : down(corner.v),
      };
    });
    return { ...line, corners };
  });
  straighten(placedBlocks, placedLines, lastsApart(zoom));
  return {
    plates: placedPlates,
    blocks: placedBlocks,
    lines: onPlates(
      placedLines.map((line) => ({ ...line, corners: softened(line.corners) })),
      plates,
      placedPlates,
    ),
  };
}

/** The places while the camera turns. Both views have the same plates, blocks, lines and corners. */
export function between(side: Places, above: Places, flat: number): Places {
  if (flat <= 0) return side;
  if (flat >= 1) return above;
  const go = (from: number, to: number) => mix(from, to, flat);
  const plates = side.plates.map((plate, at) => {
    const to = above.plates[at]!;
    return {
      ...plate,
      u: go(plate.u, to.u),
      v: go(plate.v, to.v),
      w: go(plate.w, to.w),
      d: go(plate.d, to.d),
    };
  });
  const blocks = side.blocks.map((block, at) => {
    const to = above.blocks[at]!;
    // A name finds its place from above during the turn, so its block has `rim` and `under` now.
    return { ...to, u: go(block.u, to.u), v: go(block.v, to.v) };
  });
  const lines = side.lines.map((line, at) => ({
    ...line,
    corners: line.corners.map((corner, index) => {
      const to = above.lines[at]!.corners[index]!;
      return { u: go(corner.u, to.u), v: go(corner.v, to.v), bend: go(corner.bend, to.bend) };
    }),
  }));
  return { plates, blocks, lines: onPlates(lines, side.plates, plates) };
}

// — Helpers ——————————————————————————————————————————————————————————————————

/** A row of blocks: its place from the side, and `to`, its place from above. */
interface Row {
  v: number;
  to: number;
  plate: Plate;
  /** The space it needs behind it, for its names. */
  needs: number;
  /** What belongs to it in front of it, such as a lane, keeps its distance. */
  front: number;
}

function placedRows(
  seated: readonly Block[],
  homes: ReadonlyMap<string, Plate>,
  lines: readonly PlacedLine[],
  zoom: number,
  topOf: (block: Block) => number,
): Row[] {
  const rows = [...grouped(seated, (block) => Math.round(block.v))]
    .sort(([a], [b]) => a - b)
    .map(
      ([, members]): Row => ({
        v: members[0]!.v,
        to: 0,
        plate: homes.get(members[0]!.id)!,
        needs: Math.max(...members.map(topOf)),
        front: NEAR,
      }),
    );
  const placeOf = new Map(seated.map((block) => [block.id, block.v]));
  /** The lanes in front of a row: a line leaves its block along v there, or comes to it. */
  const lanes = lines.flatMap(({ from, to, corners, width }) =>
    [
      { id: from, block: corners[0]!, corner: corners[1]! },
      { id: to, block: corners.at(-1)!, corner: corners.at(-2)! },
    ].flatMap(({ id, block, corner }) =>
      block.u === corner.u ? [{ row: placeOf.get(id), front: corner.v + width / 2 }] : [],
    ),
  );
  rows.forEach((row, at) => {
    const next = rows[at + 1];
    if (!next) return;
    let front = HALF;
    for (const lane of lanes) if (lane.row === row.v) front = Math.max(front, lane.front - row.v);
    row.front = Math.max(NEAR, front);
    next.to =
      next.plate === row.plate
        ? row.to + Math.max(ROW_PITCH, front + INSIDE / zoom + next.needs)
        : row.to + (next.plate.v - row.v) + backOf(next, zoom);
  });
  return rows;
}

/** The new place of a last system. With a straight line it goes with the row of its caller, so the line stays straight. */
function lastsOn(
  rows: readonly Row[],
  blocks: readonly Block[],
  lines: readonly PlacedLine[],
): (last: Block) => number {
  const byId = new Map(blocks.map((block) => [block.id, block]));
  const callers = new Map(
    lines.flatMap(({ from, to, corners }) => {
      const [before, end] = corners.slice(-2);
      return before && end && before.v === end.v && isStraight(corners)
        ? [[to, byId.get(from)!] as const]
        : [];
    }),
  );
  return (last) => {
    const caller = callers.get(last.id);
    return caller ? last.v + along(rows, caller.v) - caller.v : along(rows, last.v);
  };
}

/** It does not turn in the street: it goes on along its row, or along the lane in front of it. */
const isStraight = (corners: PlacedLine["corners"]): boolean => corners.length <= 3;

/** Two last systems stay so far apart that their blocks and their names are free. */
function keepApart(
  rows: readonly Row[],
  lasts: readonly Block[],
  downOf: (last: Block) => number,
  zoom: number,
): void {
  const apart = lastsApart(zoom);
  const inOrder = [...lasts].sort((a, b) => a.v - b.v);
  const wider = (at: number, by: number) => {
    for (const row of rows.slice(at)) row.to += by;
  };
  inOrder.slice(1).forEach((second, index) => {
    const first = inOrder[index]!;
    const between = () => downOf(second) - downOf(first);
    const now = between();
    if (now >= apart) return;
    // The space between two rows grows where that moves them apart the most.
    const gains = rows.map((_, at) => {
      wider(at, 1);
      const gain = between() - now;
      wider(at, -1);
      return gain;
    });
    const most = Math.max(...gains);
    if (most > 0.01) wider(gains.indexOf(most), (apart - now) / most);
  });
}

/** From one last system to the next one: their blocks and their names are free. */
const lastsApart = (zoom: number): number =>
  Math.max(BLOCK.last.side, (ROW.last + ROW.value) / zoom) + INSIDE;

/** The rows are nearer to each other than from the side, so a line can have a kink only here. */
function straighten(blocks: readonly Block[], lines: readonly PlacedLine[], apart: number): void {
  const lasts = blocks.filter((block) => block.last).sort((a, b) => a.v - b.v);
  const goals = lasts.map((last): Goal & { ends: PlacedLine["corners"][] } => {
    const own = lines
      .filter(({ to }) => to === last.id)
      .map(({ corners, width }) => {
        const straight = isStraight(corners);
        const from = corners.at(straight ? -2 : -3)!.v;
        const end = corners.at(-1)!;
        return { ends: corners.slice(-2), v: from, arrive: end.v, width, straight };
      })
      .sort((a, b) => a.arrive - b.arrive);
    return {
      v: last.v,
      half: last.side / 2,
      arrivals: own,
      ends: own.map(({ ends }) => ends),
    };
  });
  withoutKinks(goals, apart);
  goals.forEach(({ v, arrivals, ends }, at) => {
    lasts[at]!.v = v;
    arrivals.forEach(({ arrive, straight }, index) => {
      if (!straight) for (const corner of ends[index]!) corner.v = arrive;
    });
  });
}

/** From the first row of a plate to its back edge. */
function backOf({ v, plate, needs }: Row, zoom: number): number {
  return Math.max(Math.min(v - plate.v, PLATE.pad), needs + INSIDE / zoom);
}

/** The new place of `v`: near to a row the distance stays, and between two rows it becomes smaller. */
function along(rows: readonly Row[], v: number): number {
  const first = rows[0]!;
  if (v < first.v) return v - first.v + first.to;
  const at = rows.findLastIndex((row) => row.v <= v);
  const row = rows[at]!;
  const next = rows[at + 1];
  if (!next || v <= row.v + row.front) return v - row.v + row.to;
  if (v >= next.v - NEAR) return v - next.v + next.to;
  const share = clamp((v - row.v - row.front) / (next.v - NEAR - row.v - row.front));
  return mix(row.to + row.front, next.to - NEAR, share);
}

/**
 * How far each place of a plate goes to the right, so that a name on its line reaches neither the
 * next block of its row nor a line that turns between the two columns.
 */
function columnShifts(
  blocks: readonly Block[],
  lines: readonly PlacedLine[],
  wideOf: (block: Block) => number,
  zoom: number,
): (u: number) => number {
  const ids = new Set(blocks.map((block) => block.id));
  const columns = [...grouped(blocks, (block) => Math.round(block.u))].sort(([a], [b]) => a - b);
  /** The lines that go along v on this plate: their left edge, and their two ends. */
  const tracks = lines.flatMap(({ from, to, width, corners }) => {
    if (!ids.has(from) || !ids.has(to)) return [];
    return corners.slice(1).flatMap((corner, at) => {
      const start = corners[at]!;
      if (Math.abs(start.u - corner.u) > 0.01 || start.v === corner.v) return [];
      const [back, front] = [Math.min(start.v, corner.v), Math.max(start.v, corner.v)];
      return [{ u: corner.u - width / 2, back, front }];
    });
  });
  const steps = columns.slice(1).map(([u, next], at) => {
    const [column, members] = columns[at]!;
    const after = column + HALF;
    const needed = members.map((block) => {
      if (block.hangs === "left") return 0;
      const right = after + (FREE.block + wideOf(block) + NEXT) / zoom;
      // What the name can meet: the next block of its row, and a line that passes behind its row.
      const beside = next.some(({ v }) => v === block.v) ? [u - HALF] : [];
      const passing = tracks.filter(
        (track) =>
          track.u > after &&
          track.u < u - HALF &&
          track.back < block.v - HALF &&
          track.front > block.v - BAND,
      );
      return right - Math.min(...beside, ...passing.map((track) => track.u));
    });
    return { after, by: Math.max(0, ...needed) };
  });
  return (u) => steps.reduce((total, { after, by }) => (u > after + 0.01 ? total + by : total), 0);
}

/** How far the lines under the name of a block go up from the middle of its row. */
function underLines(blocks: readonly Block[], lines: readonly PlacedLine[]): Map<string, number> {
  const under = new Map(blocks.map((block) => [block.id, UNDER]));
  const byId = new Map(blocks.map((block) => [block.id, block]));
  for (const { from, width, corners } of lines) {
    const block = byId.get(from)!;
    if (block.hangs === "right" && corners[0]!.v === corners[1]!.v)
      under.set(from, Math.max(under.get(from)!, block.v - corners[0]!.v + width / 2));
  }
  return under;
}

/** A line knows the plates where it goes down and up. Here it gets the ones of its own view. */
function onPlates(
  lines: readonly PlacedLine[],
  was: readonly Plate[],
  is: readonly Plate[],
): PlacedLine[] {
  const now = (plate: Plate | null) => (plate ? is[was.indexOf(plate)]! : null);
  return lines.map((line) => ({ ...line, drop: now(line.drop), rise: now(line.rise) }));
}

const homeOf = (plates: readonly Plate[], block: Block): Plate =>
  plates.find(
    ({ u, v, w, d }) => block.u > u && block.u < u + w && block.v > v && block.v < v + d,
  )!;
