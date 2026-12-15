import { formatInteger, formatMoney, formatPercent } from "@/lib/synthesis/traces/v2/format";
import { nameWidth, type Point } from "./map-drawing";
import type { Topology, TopologyEdge, TopologyNode, TopologyNodeKind } from "./topology";
import { errorTone, evalTone, type HealthTone, p95Tone } from "./topology-view";

/**
 * The isometric map of a project's systems: one plate per GitHub repository, an Unlinked plate
 * and a plate for the external MCP clients. Each system is a small tile on a grid of its plate,
 * with a card next to it. `isoWorld` places plates and tiles in world units (x to the front
 * right, y to the front left); `isoScene` projects them to px, tilted (`iso`) or seen from
 * above (`flat`), and places the cards where they hide no tile and no other card.
 */

/** The sizes of the world, in world units; `scale` is px per unit. */
export const ISO = {
  /** A tile's side and its height. */
  tile: 1.6,
  height: 0.7,
  /** From a column to the next, and from a row to the next. */
  colPitch: 8,
  rowPitch: 4.6,
  /** Tiles in a column before the next column starts. */
  rows: 6,
  /** The tiles of a plate, a "+N more" tile included. */
  perPlate: 12,
  /** Between a plate's edge and its tiles, and between two plates across and down the screen. */
  pad: 2.4,
  gap: { across: 11, down: 10 },
  /** How thick a plate is. */
  thickness: 0.15,
  scale: 27,
} as const;

/** A line's width in px: from `min` for the smallest volume to `max` for the busiest. */
export const EDGE_WIDTH = { min: 1, max: 12 } as const;
/** The dots on the whole map, and on one line. */
export const DOT_CAP = 120;
const DOTS_PER_EDGE = 14;
/** The longest name a card shows whole, in px; a longer one ends with an ellipsis. */
export const CARD_NAME_MAX = 180;
export const CARD = { system: 56, short: 32, gap: 12 } as const;

export type IsoView = "iso" | "flat";
export type PlateKind = "repo" | "unlinked" | "clients";

export interface IsoPlate {
  id: string;
  kind: PlateKind;
  /** `owner/name` of a repository plate. */
  repo: string | null;
  x: number;
  y: number;
  w: number;
  d: number;
  /** All of its systems, the ones the "+N more" tile stands for too. */
  systems: number;
}

export interface IsoTile {
  id: string;
  plate: string;
  /** The centre of the tile on the floor. */
  x: number;
  y: number;
  /** The column on its plate, 0 first. */
  column: number;
  /** Null for the "+N more" tile. */
  node: TopologyNode | null;
  more: { count: number; names: string[] } | null;
}

export interface IsoEdge {
  kind: TopologyEdge["kind"];
  /** Tile ids: a system the plate had no room for gives its lines to the "+N more" tile. */
  from: string;
  to: string;
  count: number;
  errors: number | null;
  /** px. */
  width: number;
  /** The caller is past a red line. */
  unhealthy: boolean;
}

export interface IsoWorld {
  plates: IsoPlate[];
  tiles: IsoTile[];
  edges: IsoEdge[];
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ScenePlate {
  id: string;
  top: Point[];
  /** The two sides that face the reader; empty seen from above. */
  sides: Point[][];
  inset: Point[];
  /** Where the chip under the plate hangs: the middle of its top edge. */
  chip: Point;
}

export interface SceneTile {
  id: string;
  /** The middle of the top face. */
  center: Point;
  /** Top, then the left and the right faces (empty seen from above). */
  top: Point[];
  sides: Point[][];
  /** The ring of an unhealthy tile, on the floor. */
  ring: { cx: number; cy: number; rx: number; ry: number };
  /** An SVG transform that lays a 24px icon on the top face. */
  icon: string;
  box: Rect;
}

export type CardSide = "right" | "left" | "above" | "below";

export interface SceneCard extends Rect {
  id: string;
  side: CardSide;
}

export interface SceneEdge {
  from: string;
  to: string;
  d: string;
  /** Points along the line, from the caller, and the distance to each. */
  samples: Point[];
  distances: number[];
  length: number;
  /** Where the count sits. */
  mid: Point;
}

export interface IsoScene {
  plates: ScenePlate[];
  tiles: SceneTile[];
  cards: SceneCard[];
  edges: SceneEdge[];
  /** Everything drawn, with a margin. */
  bounds: Rect;
}

export type ChipKind = "failures" | "cost" | "p95" | "evals";
/** `plain`: a figure with no line (cost); `none`: nothing to show. */
export type ChipTone = HealthTone | "plain";

export interface CardFacts {
  volume: string;
  chips: { kind: ChipKind; text: string; tone: ChipTone }[];
}

export function isoWorld(graph: Topology): IsoWorld {
  const standsFor = new Map<string, string>();
  const shapes = plateGroups(graph.nodes).map((group) => {
    const { shown, hidden } = capped(group.nodes);
    const moreId = `more:${group.id}`;
    for (const node of hidden) standsFor.set(node.id, moreId);
    const columns = columnsOf(shown, graph.edges, group.kind);
    if (hidden.length > 0) {
      const last = columns.at(-1);
      const more = { id: moreId, more: hidden };
      if (last && last.length < ISO.rows) last.push(more);
      else columns.push([more]);
    }
    const tallest = Math.max(...columns.map((column) => column.length));
    const w = ISO.pad * 2 + (columns.length - 1) * ISO.colPitch;
    const d = ISO.pad * 2 + (tallest - 1) * ISO.rowPitch;
    return { group, columns, tallest, w, d };
  });
  const corners = arranged(shapes);
  const plates: IsoPlate[] = [];
  const tiles: IsoTile[] = [];
  shapes.forEach(({ group, columns, tallest, w, d }, index) => {
    const { x, y } = corners[index]!;
    plates.push({
      id: group.id,
      kind: group.kind,
      repo: group.repo,
      x,
      y,
      w,
      d,
      systems: group.nodes.length,
    });
    columns.forEach((column, at) => {
      const offset = (tallest - column.length) / 2;
      column.forEach((entry, row) => {
        tiles.push({
          id: entry.id,
          plate: group.id,
          x: round(x + ISO.pad + at * ISO.colPitch),
          y: round(y + ISO.pad + (row + offset) * ISO.rowPitch),
          column: at,
          node: "more" in entry ? null : entry,
          more:
            "more" in entry
              ? { count: entry.more.length, names: entry.more.map((node) => node.name) }
              : null,
        });
      });
    });
  });
  return { plates, tiles, edges: worldEdges(graph, standsFor) };
}

export function isoScene(world: IsoWorld, view: IsoView): IsoScene {
  const at = projector(view);
  const plates = world.plates.map((plate) => scenePlate(plate, at, view));
  const tiles = world.tiles.map((tile) => sceneTile(tile, at, view));
  const chips = world.plates.map((plate, index) => chipRect(plate, plates[index]!.chip));
  const cards = placeCards(world, tiles, chips);
  const centers = new Map(tiles.map((tile) => [tile.id, tile.center]));
  const edges = world.edges.map((edge) =>
    sceneEdge(edge, centers.get(edge.from)!, centers.get(edge.to)!),
  );
  const rects = [
    ...plates.flatMap((plate) => [rectOf([...plate.top, ...plate.sides.flat()])]),
    ...tiles.map((tile) => tile.box),
    ...cards,
    ...chips,
  ];
  return { plates, tiles, cards, edges, bounds: grow(union(rects), 24) };
}

/** A line's width: the square root of its share of the busiest line. */
export function edgeWidth(count: number, max: number): number {
  if (max <= 0 || count <= 0) return EDGE_WIDTH.min;
  return EDGE_WIDTH.min + (EDGE_WIDTH.max - EDGE_WIDTH.min) * Math.sqrt(Math.min(1, count / max));
}

/**
 * The dots on each line, by its volume: at least one each while the cap allows, never more than
 * `DOT_CAP` in all. The quietest lines lose theirs first.
 */
export function dotCounts(counts: readonly number[]): number[] {
  const sum = counts.reduce((total, count) => total + Math.max(0, count), 0);
  if (sum === 0) return counts.map(() => (counts.length <= DOT_CAP ? 1 : 0));
  const dots = counts.map((count) =>
    Math.min(DOTS_PER_EDGE, Math.max(1, Math.round((DOT_CAP * Math.max(0, count)) / sum))),
  );
  const quietFirst = counts.map((_, index) => index).sort((a, b) => counts[a]! - counts[b]!);
  let total = dots.reduce((all, n) => all + n, 0);
  while (total > DOT_CAP) {
    const busiest = dots.indexOf(Math.max(...dots));
    if (dots[busiest]! > 1) dots[busiest]!--;
    else dots[quietFirst.find((index) => dots[index]! > 0)!] = 0;
    total--;
  }
  return dots;
}

/** The point at `distance` px along a line, from its caller. */
export function pointAt(edge: Pick<SceneEdge, "samples" | "distances">, distance: number): Point {
  const { samples, distances } = edge;
  if (distance <= 0) return samples[0]!;
  for (let index = 1; index < samples.length; index++) {
    if (distances[index]! < distance) continue;
    const span = distances[index]! - distances[index - 1]!;
    const share = span === 0 ? 0 : (distance - distances[index - 1]!) / span;
    const a = samples[index - 1]!;
    const b = samples[index]!;
    return { x: a.x + (b.x - a.x) * share, y: a.y + (b.y - a.y) * share };
  }
  return samples.at(-1)!;
}

/** What a card shows. An MCP client shows its name and its calls only. */
export function cardFacts(node: TopologyNode): CardFacts {
  const volume = volumeText(node);
  if (node.kind === "client") return { volume, chips: [] };
  return {
    volume,
    chips: [
      { kind: "failures", text: formatPercent(node.errorRate), tone: errorTone(node.errorRate) },
      node.costUsd === null
        ? { kind: "cost", text: "—", tone: "none" }
        : { kind: "cost", text: formatMoney(node.costUsd), tone: "plain" },
      {
        kind: "p95",
        text: node.p95Ms === null ? "—" : msText(node.p95Ms),
        tone: p95Tone(node.p95Ms),
      },
      node.evals === null
        ? { kind: "evals", text: "No evals", tone: "none" }
        : {
            kind: "evals",
            text: `${Math.round(node.evals.correct * 100)}% · ${formatInteger(node.evals.cases)}`,
            tone: evalTone(node.evals),
          },
    ],
  };
}

/** "1,270 runs" or "84 calls": agents, workflows and tasks run; the others are called. */
export function volumeText(node: Pick<TopologyNode, "kind" | "count">): string {
  const runs = node.kind === "agent" || node.kind === "workflow" || node.kind === "task";
  const noun = runs ? "run" : "call";
  return `${formatInteger(node.count)} ${noun}${node.count === 1 ? "" : "s"}`;
}

/** The tiles whose name holds the query, whatever the case; none for a blank query. */
export function matchTiles(world: IsoWorld, query: string): string[] {
  const words = query.trim().toLowerCase();
  if (!words) return [];
  return world.tiles
    .filter((tile) =>
      (tile.node ? [tile.node.name] : (tile.more?.names ?? [])).some((name) =>
        name.toLowerCase().includes(words),
      ),
    )
    .map((tile) => tile.id);
}

// — Helpers ——————————————————————————————————————————————————————————————————

interface Group {
  id: string;
  kind: PlateKind;
  repo: string | null;
  nodes: TopologyNode[];
}

type Entry = TopologyNode | { id: string; more: TopologyNode[] };

const KIND_ORDER: Record<TopologyNodeKind, number> = {
  project: 0,
  agent: 1,
  workflow: 2,
  task: 3,
  mcp: 4,
  llm: 5,
  client: 6,
};
const CALLERS: ReadonlySet<TopologyNodeKind> = new Set(["project", "agent", "workflow", "task"]);
/** How deep a chain of handoffs goes in columns before it stops moving right. */
const MAX_DEPTH = 3;
const SAMPLES = 32;

/** The clients first, then the repositories, busiest first, then Unlinked. */
function plateGroups(nodes: readonly TopologyNode[]): Group[] {
  const clients = nodes.filter((node) => node.kind === "client");
  const repos = new Map<string, TopologyNode[]>();
  const unlinked: TopologyNode[] = [];
  for (const node of nodes) {
    if (node.kind === "client") continue;
    if (node.repo === null) unlinked.push(node);
    else repos.set(node.repo, [...(repos.get(node.repo) ?? []), node]);
  }
  const volume = (group: readonly TopologyNode[]) => group.reduce((sum, n) => sum + n.count, 0);
  const linked = [...repos]
    .sort(([a, one], [b, other]) => volume(other) - volume(one) || a.localeCompare(b))
    .map(([repo, group]): Group => ({ id: `repo:${repo}`, kind: "repo", repo, nodes: group }));
  return [
    ...(clients.length
      ? [{ id: "clients", kind: "clients" as const, repo: null, nodes: clients }]
      : []),
    ...linked,
    ...(unlinked.length
      ? [{ id: "unlinked", kind: "unlinked" as const, repo: null, nodes: unlinked }]
      : []),
  ];
}

/**
 * The plates' corners: in rows across the screen, about half again as many plates in a row as
 * there are rows, each row centred. On the screen, a plate spans w + d along x - y (across) and
 * along x + y (down): plates apart along either line never overlap, and the gaps leave room for
 * the cards.
 */
function arranged(shapes: readonly { w: number; d: number }[]): Point[] {
  const perRow = Math.max(1, Math.ceil(Math.sqrt(shapes.length * 1.5)));
  const corners: Point[] = [];
  let down = 0;
  for (let first = 0; first < shapes.length; first += perRow) {
    const row = shapes.slice(first, first + perRow);
    const spans = row.map(({ w, d }) => w + d);
    const tallest = Math.max(...spans);
    const across = spans.reduce((sum, span) => sum + span, 0) + ISO.gap.across * (row.length - 1);
    let left = -across / 2;
    row.forEach(({ w, d }, index) => {
      const u = left + spans[index]! / 2;
      const v = down + tallest / 2;
      corners.push({ x: round((u + v) / 2 - w / 2), y: round((v - u) / 2 - d / 2) });
      left += spans[index]! + ISO.gap.across;
    });
    down += tallest + ISO.gap.down;
  }
  return corners;
}

/** The busiest systems that fit; one place is the "+N more" tile's when they do not all fit. */
function capped(nodes: readonly TopologyNode[]): { shown: TopologyNode[]; hidden: TopologyNode[] } {
  if (nodes.length <= ISO.perPlate) return { shown: [...nodes], hidden: [] };
  const busiest = [...nodes].sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
  return { shown: busiest.slice(0, ISO.perPlate - 1), hidden: busiest.slice(ISO.perPlate - 1) };
}

/**
 * The columns of a plate: callers by how deep in a chain of handoffs they stand, then what they
 * call. A column longer than `ISO.rows` goes on in the next one.
 */
function columnsOf(
  nodes: readonly TopologyNode[],
  edges: readonly TopologyEdge[],
  kind: PlateKind,
): Entry[][] {
  const stage = new Map<string, number>(nodes.map((node) => [node.id, 0]));
  if (kind !== "clients") {
    const handoffs = edges.filter(
      (edge) => edge.kind === "handoff" && stage.has(edge.from) && stage.has(edge.to),
    );
    for (let pass = 0; pass < nodes.length; pass++)
      for (const edge of handoffs)
        stage.set(
          edge.to,
          Math.min(MAX_DEPTH, Math.max(stage.get(edge.to)!, stage.get(edge.from)! + 1)),
        );
    const callers = nodes.filter((node) => CALLERS.has(node.kind));
    const after = callers.length ? Math.max(...callers.map((node) => stage.get(node.id)!)) + 1 : 0;
    for (const node of nodes) if (!CALLERS.has(node.kind)) stage.set(node.id, after);
  }
  const stages = [...new Set(stage.values())].sort((a, b) => a - b);
  return stages.flatMap((at) => {
    const column = nodes
      .filter((node) => stage.get(node.id) === at)
      .sort(
        (a, b) =>
          KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || b.count - a.count || a.id.localeCompare(b.id),
      );
    const chunks: Entry[][] = [];
    for (let start = 0; start < column.length; start += ISO.rows)
      chunks.push(column.slice(start, start + ISO.rows));
    return chunks;
  });
}

/** The graph's edges between tiles: a hidden system's go to its "+N more" tile, summed. */
function worldEdges(graph: Topology, standsFor: ReadonlyMap<string, string>): IsoEdge[] {
  const unhealthy = new Set(graph.nodes.filter((node) => node.unhealthy).map((node) => node.id));
  const merged = new Map<string, Omit<IsoEdge, "width">>();
  for (const edge of graph.edges) {
    const from = standsFor.get(edge.from) ?? edge.from;
    const to = standsFor.get(edge.to) ?? edge.to;
    if (from === to) continue;
    const key = `${from}|${to}`;
    const seen = merged.get(key);
    merged.set(key, {
      kind: seen?.kind ?? edge.kind,
      from,
      to,
      count: (seen?.count ?? 0) + edge.count,
      errors:
        seen?.errors == null && edge.errors === null
          ? null
          : (seen?.errors ?? 0) + (edge.errors ?? 0),
      unhealthy: (seen?.unhealthy ?? false) || (from === edge.from && unhealthy.has(from)),
    });
  }
  const edges = [...merged.values()].sort(
    (a, b) => b.count - a.count || a.from.localeCompare(b.from) || a.to.localeCompare(b.to),
  );
  const max = Math.max(0, ...edges.map((edge) => edge.count));
  return edges.map((edge) => ({ ...edge, width: round(edgeWidth(edge.count, max)) }));
}

type Projector = (x: number, y: number, z?: number) => Point;

/** Tilted: the floor's axes at 30° and height straight up. Above: the floor turned 45°, no height. */
const AXES: Record<IsoView, { ax: number; ay: number; bx: number; by: number; cz: number }> = {
  iso: { ax: Math.sqrt(3) / 2, ay: 0.5, bx: -Math.sqrt(3) / 2, by: 0.5, cz: 1 },
  flat: { ax: Math.SQRT1_2, ay: Math.SQRT1_2, bx: -Math.SQRT1_2, by: Math.SQRT1_2, cz: 0 },
};

function projector(view: IsoView): Projector {
  const { ax, ay, bx, by, cz } = AXES[view];
  const s = ISO.scale;
  return (x, y, z = 0) => ({
    x: round((x * ax + y * bx) * s),
    y: round((x * ay + y * by - z * cz) * s),
  });
}

function floor(at: Projector, x: number, y: number, w: number, d: number, z = 0): Point[] {
  return [at(x, y, z), at(x + w, y, z), at(x + w, y + d, z), at(x, y + d, z)];
}

function scenePlate(plate: IsoPlate, at: Projector, view: IsoView): ScenePlate {
  const { x, y, w, d } = plate;
  const t = ISO.thickness;
  const inset = ISO.pad * 0.3;
  return {
    id: plate.id,
    top: floor(at, x, y, w, d),
    sides:
      view === "iso"
        ? [
            [at(x, y + d, -t), at(x + w, y + d, -t), at(x + w, y + d), at(x, y + d)],
            [at(x + w, y, -t), at(x + w, y + d, -t), at(x + w, y + d), at(x + w, y)],
          ]
        : [],
    inset: floor(at, x + inset, y + inset, w - 2 * inset, d - 2 * inset),
    chip: at(x + w, y + d),
  };
}

function sceneTile(tile: IsoTile, at: Projector, view: IsoView): SceneTile {
  const half = ISO.tile / 2;
  const [x0, y0, x1, y1, h] = [
    tile.x - half,
    tile.y - half,
    tile.x + half,
    tile.y + half,
    ISO.height,
  ];
  const top = floor(at, x0, y0, ISO.tile, ISO.tile, h);
  const sides =
    view === "iso"
      ? [
          [at(x0, y1), at(x1, y1), at(x1, y1, h), at(x0, y1, h)],
          [at(x1, y0), at(x1, y1), at(x1, y1, h), at(x1, y0, h)],
        ]
      : [];
  const { ax, ay, bx, by } = AXES[view];
  const radius = ISO.tile;
  const base = at(tile.x, tile.y);
  const center = at(tile.x, tile.y, h);
  const size = ISO.tile * 0.62;
  const k = (size / 24) * ISO.scale;
  const corner = at(tile.x - size / 2, tile.y - size / 2, h);
  // Seen from above, the icon stands upright on the turned tile.
  const icon =
    view === "iso"
      ? `matrix(${fixed(ax * k)} ${fixed(ay * k)} ${fixed(bx * k)} ${fixed(by * k)} ${corner.x} ${corner.y})`
      : `matrix(${fixed(k)} 0 0 ${fixed(k)} ${round(center.x - 12 * k)} ${round(center.y - 12 * k)})`;
  return {
    id: tile.id,
    center,
    top,
    sides,
    ring: {
      cx: base.x,
      cy: base.y,
      rx: round(radius * Math.hypot(ax, bx) * ISO.scale),
      ry: round(radius * Math.hypot(ay, by) * ISO.scale),
    },
    icon,
    box: rectOf([...top, ...sides.flat()]),
  };
}

/** The chip under a plate: "repo: owner/name" over "N systems". */
function chipRect(plate: IsoPlate, anchor: Point): Rect {
  const label =
    plate.kind === "repo"
      ? `repo: ${plate.repo}`
      : plate.kind === "clients"
        ? "External MCP clients"
        : "Unlinked";
  const width = Math.ceil(nameWidth(label) * 1.1) + 40;
  return { x: round(anchor.x - width / 2), y: round(anchor.y + 14), width, height: 52 };
}

/**
 * Each card on the first side that covers no tile, no chip and no card placed before it: the
 * first column's to the left, the others' to the right, then the other side, above and below.
 * Where every side covers something, the side that covers least.
 */
function placeCards(
  world: IsoWorld,
  tiles: readonly SceneTile[],
  chips: readonly Rect[],
): SceneCard[] {
  const columns = new Map<string, number>();
  for (const tile of world.tiles)
    columns.set(tile.plate, Math.max(columns.get(tile.plate) ?? 0, tile.column + 1));
  const placed: SceneCard[] = [];
  const boxes = tiles.map((tile) => grow(tile.box, 4));
  world.tiles.forEach((tile, index) => {
    const scene = tiles[index]!;
    const { width, height } = cardSize(tile);
    const first = tile.column === 0 && (columns.get(tile.plate) ?? 1) > 1;
    const order: CardSide[] = first
      ? ["left", "right", "above", "below"]
      : ["right", "left", "above", "below"];
    const others = [
      ...boxes.filter((_, at) => at !== index),
      ...chips,
      ...placed.map((card) => grow(card, 6)),
    ];
    let best: SceneCard | null = null;
    let bestCover = Number.POSITIVE_INFINITY;
    for (const side of order) {
      const card = { id: tile.id, side, ...beside(scene.box, scene.center, width, height, side) };
      const cover = others.reduce((sum, other) => sum + overlap(card, other), 0);
      if (cover < bestCover) [best, bestCover] = [card, cover];
      if (cover === 0) break;
    }
    placed.push(best!);
  });
  return placed;
}

function beside(box: Rect, center: Point, width: number, height: number, side: CardSide): Rect {
  const gap = CARD.gap;
  const at = {
    right: { x: box.x + box.width + gap, y: center.y - height / 2 },
    left: { x: box.x - gap - width, y: center.y - height / 2 },
    above: { x: center.x - width / 2, y: box.y - gap - height },
    below: { x: center.x - width / 2, y: box.y + box.height + gap },
  }[side];
  return { x: round(at.x), y: round(at.y), width, height };
}

/** A card's size in px, from its words: the card is drawn at this width. */
export function cardSize(tile: Pick<IsoTile, "node" | "more">): { width: number; height: number } {
  if (!tile.node) {
    const words = `+${formatInteger(tile.more?.count ?? 0)} more`;
    return {
      width: Math.ceil(nameWidth(words) * 1.1 + nameWidth("systems") + 40),
      height: CARD.short,
    };
  }
  const facts = cardFacts(tile.node);
  const name = Math.min(CARD_NAME_MAX, nameWidth(tile.node.name) * (14 / 12));
  const head = 14 + 6 + name + 6 + nameWidth(facts.volume) * 0.9;
  const chips = facts.chips.reduce(
    (sum, chip) =>
      sum +
      10 +
      (chip.kind === "cost" || chip.tone === "none" ? 0 : 15) +
      nameWidth(chip.text) * 0.9 +
      4,
    0,
  );
  return {
    width: Math.ceil(Math.max(head, chips) + 20),
    height: facts.chips.length ? CARD.system : CARD.short,
  };
}

/** A curve from the caller to the callee that leaves and arrives level. */
function sceneEdge(edge: IsoEdge, from: Point, to: Point): SceneEdge {
  const dx = to.x - from.x;
  const reach = Math.sign(dx || 1) * Math.max(Math.abs(dx) * 0.45, 40);
  const c1 = { x: from.x + reach, y: from.y };
  const c2 = { x: to.x - reach, y: to.y };
  const samples: Point[] = [];
  for (let step = 0; step <= SAMPLES; step++) {
    const t = step / SAMPLES;
    const u = 1 - t;
    samples.push({
      x: round(u * u * u * from.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * to.x),
      y: round(u * u * u * from.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * to.y),
    });
  }
  const distances = [0];
  for (let index = 1; index < samples.length; index++) {
    const a = samples[index - 1]!;
    const b = samples[index]!;
    distances.push(distances[index - 1]! + Math.hypot(b.x - a.x, b.y - a.y));
  }
  const length = distances.at(-1)!;
  const mid = pointAt({ samples, distances }, length / 2);
  return {
    from: edge.from,
    to: edge.to,
    d: `M${from.x},${from.y} C${round(c1.x)},${round(c1.y)} ${round(c2.x)},${round(c2.y)} ${to.x},${to.y}`,
    samples,
    distances,
    length,
    mid: { x: round(mid.x), y: round(mid.y) },
  };
}

function msText(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${(ms / 60_000).toFixed(1)}m`;
}

function rectOf(points: readonly Point[]): Rect {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

function union(rects: readonly Rect[]): Rect {
  if (rects.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  const x = Math.min(...rects.map((rect) => rect.x));
  const y = Math.min(...rects.map((rect) => rect.y));
  const right = Math.max(...rects.map((rect) => rect.x + rect.width));
  const bottom = Math.max(...rects.map((rect) => rect.y + rect.height));
  return { x, y, width: right - x, height: bottom - y };
}

function grow(rect: Rect, by: number): Rect {
  return {
    x: rect.x - by,
    y: rect.y - by,
    width: rect.width + 2 * by,
    height: rect.height + 2 * by,
  };
}

function overlap(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

function fixed(value: number): number {
  return Math.round(value * 1000) / 1000;
}
