import { grouped, sum } from "./collections";
import {
  isLast,
  type MapLine,
  type MapPart,
  type MapPlate,
  type MapSystem,
  type SystemsMap,
} from "./model";
import { LINE, ROOM } from "./sizes";

/**
 * Which row and column each system has on its plate, and which way each line goes. It is the same
 * for every view of the map: `places.ts` gives the plan its places on the floor.
 */

export interface Seat {
  id: string;
  column: number;
  row: number;
}

export interface PlannedPlate extends MapPlate {
  seats: Seat[];
  rows: number;
  columns: number;
}

export interface Route {
  id: string;
  from: string;
  to: string;
  width: number;
  /**
   * How it leaves: along its `row`; in `steps` to another row, between two columns; in a `lane` in
   * front of the other blocks of its row; or `around`, in lanes at both ends, where a block is in
   * the way or the target stands further back.
   */
  out: "row" | "steps" | "lane" | "around";
  /** How it arrives: at a `block` of the same plate, at a `last` system, or in a `lane` from the street. */
  into: "block" | "last" | "lane" | "around";
  /** How far down the map it begins and ends, in rows: lines side by side have this order. */
  start: number;
  aim: number;
}

export interface PlannedPart {
  plates: PlannedPlate[];
  /** The last systems, from the back to the front. */
  lasts: string[];
  routes: Route[];
}

/** How many columns come after the first one, however long a chain of handoffs is. */
export const MAX_DEPTH = 3;

export function planOf(map: Pick<SystemsMap, "parts" | "lines">): PlannedPart[] {
  const parts = map.parts.map(plannedPart);
  // One width is the same number of calls in the full map, so all lines become thinner together.
  const most = Math.max(1, ...map.lines.map((line) => line.count));
  const counts = new Map(map.lines.map((line) => [line.id, line.count]));
  const routes = parts.flatMap((part) => part.routes);
  for (const route of routes) route.width = lineWidth((counts.get(route.id) ?? 0) / most);
  const thin = Math.min(
    1,
    ...bundlesOf(routes).map(
      ({ widths, room }) => (room - LINE.gap * (widths.length - 1)) / sum(widths),
    ),
  );
  for (const route of routes) route.width = Math.max(LINE.thin, route.width * thin);
  return parts;
}

/** The order in which people read the map: plate by plate, row by row, then the last systems. */
export function readingOrder(plan: readonly PlannedPart[]): string[] {
  const seated = plan.flatMap(({ plates }) =>
    plates.flatMap(({ seats }) =>
      [...seats].sort((a, b) => a.row - b.row || a.column - b.column).map((seat) => seat.id),
    ),
  );
  return [...seated, ...plan.flatMap((part) => part.lasts)];
}

// — Helpers ——————————————————————————————————————————————————————————————————

/** The root of the share: the busiest line has thousands of times the calls of the quietest. */
const lineWidth = (share: number): number => LINE.least + LINE.more * Math.sqrt(share);

function plannedPart(part: MapPart): PlannedPart {
  const plates = part.plates.map((plate) => plannedPlate(plate, part));
  const seats = new Map<string, Placed>();
  let above = 0;
  for (const plate of plates) {
    for (const seat of plate.seats) seats.set(seat.id, { ...seat, plate, down: above + seat.row });
    above += plate.rows;
  }
  // A last system wants the middle of its callers. With none, it stands after the others.
  const downOf = (id: string): number => {
    const seat = seats.get(id);
    if (seat) return seat.down;
    const calls = part.lines.filter((line) => line.to === id);
    const weight = sum(calls.map((line) => Math.sqrt(line.count)));
    if (weight === 0) return above;
    return sum(calls.map((line) => seats.get(line.from)!.down * Math.sqrt(line.count))) / weight;
  };
  const lasts = part.systems
    .filter(isLast)
    .map(({ id, count }) => ({ id, count, down: downOf(id) }))
    .sort((a, b) => a.down - b.down || b.count - a.count || a.id.localeCompare(b.id))
    .map(({ id }) => id);
  return {
    plates,
    lasts,
    routes: part.lines.map((line) => ({
      ...routeOf(line, seats),
      width: LINE.thin,
      start: downOf(line.from),
      // Two last systems with the same callers want the same place: their order decides.
      aim: downOf(line.to) + Math.max(0, lasts.indexOf(line.to)) / 1000,
    })),
  };
}

interface Placed extends Seat {
  plate: PlannedPlate;
  down: number;
}

/**
 * The callers in columns by who hands work to whom: the busiest one that a system calls stands in
 * its row, so the line between them is straight. The servers of the repository have the last column.
 */
function plannedPlate(plate: MapPlate, part: MapPart): PlannedPlate {
  const members = part.systems.filter((system) => system.plate === plate.id);
  const servers = members.filter(isServer);
  const callers = members.filter((system) => !isServer(system));
  const own = new Set(callers.map((system) => system.id));
  const lined = new Set(part.lines.flatMap((line) => [line.from, line.to]));
  const stageOf = (system: MapSystem) => part.stage.get(system.id) ?? 0;
  const seats = new Map<string, Seat>();
  let rows = 0;
  const seat = (id: string, column: number, row: number) => {
    seats.set(id, { id, column, row });
    rows = Math.max(rows, row + 1);
    const next = part.lines.filter((line) => line.from === id && own.has(line.to));
    const straight = column < MAX_DEPTH ? next.find((line) => !seats.has(line.to)) : undefined;
    for (const line of next)
      if (!seats.has(line.to))
        seat(line.to, Math.min(MAX_DEPTH, column + 1), line === straight ? row : rows);
  };
  const linked = callers.filter((system) => lined.has(system.id));
  const first = Math.min(...linked.map(stageOf));
  const starts = linked.filter((system) => stageOf(system) === first);
  for (const { id } of [...starts, ...linked, ...callers]) if (!seats.has(id)) seat(id, 0, rows);

  const last = callers.length === 0 ? 0 : columnsOf(seats);
  const taken = new Set<number>();
  for (const { id } of servers) {
    // In the row of its busiest caller when that is free, so its busiest line is straight.
    const caller = part.lines.find((line) => line.to === id && seats.has(line.from));
    const wanted = caller && seats.get(caller.from)!.row;
    const row = wanted !== undefined && !taken.has(wanted) ? wanted : freeRow(taken);
    taken.add(row);
    rows = Math.max(rows, row + 1);
    seats.set(id, { id, column: last, row });
  }
  return { ...plate, seats: [...seats.values()], rows, columns: columnsOf(seats) };
}

const isServer = (system: MapSystem): boolean => system.kind === "mcp" || system.kind === "llm";

const columnsOf = (seats: ReadonlyMap<string, Seat>): number =>
  Math.max(-1, ...[...seats.values()].map((seat) => seat.column)) + 1;

function freeRow(taken: ReadonlySet<number>): number {
  let row = 0;
  while (taken.has(row)) row += 1;
  return row;
}

function routeOf(
  { id, from, to }: MapLine,
  seats: ReadonlyMap<string, Placed>,
): Pick<Route, "id" | "from" | "to" | "out" | "into"> {
  const [a, b] = [seats.get(from)!, seats.get(to)];
  /** A block of the row of `at` stands between two columns. */
  const blocked = (at: Placed, after: number, before: number) =>
    at.plate.seats.some(({ row, column }) => row === at.row && column > after && column < before);
  if (!b || a.plate !== b.plate) {
    const out = blocked(a, a.column, Number.POSITIVE_INFINITY) ? "lane" : "row";
    return { id, from, to, out, into: b ? "lane" : "last" };
  }
  if (b.column <= a.column || blocked(b, a.column, b.column))
    return { id, from, to, out: "around", into: "around" };
  return { id, from, to, out: a.row === b.row ? "row" : "steps", into: "block" };
}

/** The lines that lie side by side at one side of a block. Together they are not wider than their room. */
function bundlesOf(routes: readonly Route[]): { widths: number[]; room: number }[] {
  const front = (side: Route["out"] | Route["into"]) => side === "lane" || side === "around";
  return [
    ...grouped(routes, ({ from, out }) => `${from} ${front(out)}`).values(),
    ...grouped(routes, ({ to, into }) => `${to} ${front(into)}`).values(),
  ]
    .filter((bundle) => bundle.length > 1)
    .map((bundle) => ({
      widths: bundle.map((route) => route.width),
      room: bundle.every((route) => route.into === "last" && route.to === bundle[0]!.to)
        ? ROOM.last
        : ROOM.system,
    }));
}
