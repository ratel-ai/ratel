import { formatInteger } from "@/lib/synthesis/traces/v2/format";
import { AGENT_ERROR_PILL_RATE, agentTree } from "./agents-model";
import { nameLines, type Point, TURN } from "./map-drawing";
import type { Topology, TopologyEdge, TopologyNode } from "./topology";

/**
 * The topology map's layout, left to right: a column per handoff depth, the
 * MCP servers in the last column. The nodes keep the graph's order, so the
 * same graph always draws the same map.
 *
 * Between two columns the arrows leave their box, turn, each sender on its own
 * vertical line, then go straight to their box. A count is above one of the two
 * straight parts, where nothing turns: so it touches no arrow. An arrow that skips
 * a column, goes back or stays in its column crosses the boxes on a lane between them.
 *
 * Not every edge is drawn the same: a map with five agents that each call five
 * servers has twenty-five calls, and twenty-five solid, labelled arrows hide each
 * other. Handoffs are drawn in full; calls are quiet (thin, faint, no count, one
 * shared arrowhead per server) but for the few that fail the most; a hover on a box
 * brings its own edges forward.
 */

/** How an edge is drawn when nothing is hovered. */
export type EdgeEmphasis = "handoff" | "alert" | "quiet";

export interface Box extends Point {
  width: number;
  height: number;
}

export interface PlacedNode extends TopologyNode, Box {
  /** The name as the box shows it: whole on up to three lines, else its start and its end. */
  lines: string[];
  /** The lines do not hold the whole name. */
  shortened: boolean;
}

export interface PlacedEdge extends TopologyEdge {
  fromName: string;
  toName: string;
  /** The arrow, as horizontal and vertical parts from box to box. */
  points: Point[];
  /** Stroke width in px. */
  width: number;
  /** The room of its count, at the box it goes to. */
  label: Box;
  /** The same at the box it comes from, for a quiet call: those into one server share its end. */
  senderLabel: Box | null;
  emphasis: EdgeEmphasis;
}

/** How one edge looks, with or without a hovered node. */
export interface EdgeView {
  opacity: number;
  /** Where its count is written; null while it shows none. */
  label: Box | null;
  tone: "neutral" | "danger";
  width: number;
}

export interface TopologyLayout {
  nodes: PlacedNode[];
  edges: PlacedEdge[];
  width: number;
  height: number;
}

/** A node before its column has an x. */
interface Cell {
  node: TopologyNode;
  column: number;
  lines: string[];
  y: number;
  height: number;
}

/** An edge between two cells. */
interface Flow {
  edge: TopologyEdge;
  from: Cell;
  to: Cell;
  emphasis: EdgeEmphasis;
  /** Where it meets the box it goes to: the quiet calls into one server share one port. */
  port: string;
  /** Goes to the next column; every other edge takes a lane. */
  direct: boolean;
  /** One per sender and column it goes to. */
  lane: string;
}

/**
 * Wide enough for "1,165 runs, 21% with an error" on one line. `height` is the least: a box
 * grows with its name and with the arrows it gets.
 */
export const TOPOLOGY_BOX = { width: 264, height: 48, rowGap: 28 } as const;
/** Where a box's text starts (after its icon), the room kept at its right edge, and a line's height. */
export const TOPOLOGY_TEXT = { inset: 36, end: 12, charPx: 6.5, line: 16 } as const;
const NAME_ROOM = TOPOLOGY_BOX.width - TOPOLOGY_TEXT.inset - TOPOLOGY_TEXT.end;
/** The characters a line of 12px text holds in a box; a longer count line is cut with an ellipsis. */
export const TOPOLOGY_LINE_CHARS = Math.floor(NAME_ROOM / TOPOLOGY_TEXT.charPx);
/** The calls that fail the most stay red and labelled without a hover; the others wait for one. */
export const MAX_ALERT_EDGES = 2;
const MAX_NAME_LINES = 3;
const PADDING = { x: 28, y: 14 } as const;
const MIN_STROKE = 1;
const MAX_STROKE = 5;
/** A quiet call is at most this wide: many of them must not make a wall. */
const QUIET_MAX_STROKE = 1.5;
/** A hovered box's edges are at least this wide. */
const FOCUS_MIN_STROKE = QUIET_MAX_STROKE + 0.5;
/** How visible each kind of edge is with nothing hovered; a hover shows its node's edges in full. */
const OPACITY = { handoff: 0.8, alert: 0.9, quiet: 0.3, focused: 1, faded: 0.06 } as const;
/** A count: its line, its room over the arrow, and what one of its 12px figures takes. */
const LABEL = { height: 16, above: 1, charPx: 7.3, gap: 4 } as const;
/** After a count: the arrowhead. */
const ARROW = 12;
/** Between two arrows that reach one box: room for a count. */
const PORT_GAP = 23;
/** Between two vertical lines, and between two lanes. */
const TRUNK_GAP = 8;
const LANE_GAP = 7;
/** Between two columns, at least. */
const MIN_GAP = 72;
/** What a lane keeps free over a box (its top count stands out a little), under it, and beside another arrow. */
const CLEAR = { above: 14, below: 8, line: 6 } as const;

export function topologyLayout(graph: Topology): TopologyLayout {
  const columns = columnsOf(graph);
  if (columns.length === 0) return { nodes: [], edges: [], width: 0, height: 0 };
  const cells = placeRows(columns, graph.edges);
  const flows = flowsOf(graph.edges, cells);
  const ports = placePorts(flows);
  const exits = placeExits(flows, ports);
  const lanes = placeLanes(flows, cells, ports, exits);
  const gaps = placeGaps(columns.length, flows, ports, exits, lanes);

  const nodes = cells.map(
    ({ node, column, lines, y, height }): PlacedNode => ({
      ...node,
      lines,
      shortened: lines.join("").replace(/\s/g, "") !== node.name.replace(/\s/g, ""),
      x: gaps[column].right,
      y,
      width: TOPOLOGY_BOX.width,
      height,
    }),
  );
  const most = Math.max(1, ...flows.map(({ edge }) => edge.count));
  const edges = flows.map((flow): PlacedEdge => {
    const { edge, from, to, emphasis } = flow;
    const start = gaps[from.column].right + TOPOLOGY_BOX.width;
    const end = gaps[to.column].right;
    const exit = at(exits, from.node.id);
    const port = at(ports, flow.port);
    const turn = at(gaps[from.column + 1].trunks, from.node.id);
    const points: Point[] = [
      { x: start, y: exit },
      { x: turn, y: exit },
    ];
    if (flow.direct) points.push({ x: turn, y: port });
    else {
      const lane = at(lanes, flow.lane);
      const entry = at(gaps[to.column].trunks, from.node.id);
      points.push({ x: turn, y: lane }, { x: entry, y: lane }, { x: entry, y: port });
    }
    const top = emphasis === "quiet" ? QUIET_MAX_STROKE : MAX_STROKE;
    const width = round(MIN_STROKE + (top - MIN_STROKE) * (edge.count / most));
    const room = countWidth(edge.count);
    const over = (y: number, stroke: number) => y - stroke / 2 - LABEL.above - LABEL.height;
    return {
      ...edge,
      fromName: from.node.name,
      toName: to.node.name,
      points: straight([...points, { x: end, y: port }]),
      width,
      label: {
        x: end - ARROW - room,
        y: over(port, Math.max(width, FOCUS_MIN_STROKE)),
        width: room,
        height: LABEL.height,
      },
      senderLabel:
        emphasis === "quiet"
          ? {
              x: start + LABEL.gap,
              // Its sender's handoffs leave on the same line, and they can be wider.
              y: over(exit, MAX_STROKE),
              width: room,
              height: LABEL.height,
            }
          : null,
      emphasis,
    };
  });
  return {
    nodes,
    edges,
    width: Math.ceil(gaps[columns.length].right + PADDING.x),
    height: Math.ceil(
      Math.max(
        ...cells.map((cell) => cell.y + cell.height + PADDING.y),
        ...[...lanes.values()].map((lane) => lane + PADDING.y / 2),
      ),
    ),
  };
}

/**
 * How an edge looks. With nothing hovered (`focus` null), by its emphasis. With a node hovered,
 * that node's edges come forward in full, with their counts and red where they fail, and the
 * rest fade. The calls into a hovered server show their counts where they start.
 */
export function edgeView(edge: PlacedEdge, focus: string | null): EdgeView {
  if (focus !== null) {
    const mine = edge.from === focus || edge.to === focus;
    const label = edge.to === focus ? (edge.senderLabel ?? edge.label) : edge.label;
    return {
      opacity: mine ? OPACITY.focused : OPACITY.faded,
      label: mine ? label : null,
      tone: mine && failing(edge) ? "danger" : "neutral",
      width: mine ? Math.max(edge.width, FOCUS_MIN_STROKE) : edge.width,
    };
  }
  return {
    opacity: OPACITY[edge.emphasis],
    label: edge.emphasis === "quiet" ? null : edge.label,
    tone: edge.emphasis === "alert" ? "danger" : "neutral",
    width: edge.width,
  };
}

/** A box grown from its middle until it holds its whole name. */
export function wholeBox(node: PlacedNode): PlacedNode {
  const lines = nameLines(node.name, NAME_ROOM, Number.POSITIVE_INFINITY);
  const height = Math.max(node.height, boxHeight(lines));
  return {
    ...node,
    lines,
    shortened: false,
    y: Math.max(1, node.y - (height - node.height) / 2),
    height,
  };
}

// — Helpers ——————————————————————————————————————————————————————————————————

/** The project and the agents by handoff depth (a handoff that closes a loop does not nest), then the servers. */
function columnsOf(graph: Topology): TopologyNode[][] {
  const agents = graph.nodes.filter((node) => node.kind === "agent");
  const handoffs = graph.edges.filter((edge) => edge.kind === "handoff");
  const tree = agentTree(
    agents.map((node) => ({
      key: node.id,
      displayName: node.name,
      calls: node.count,
      errors: 0,
      errorRate: node.errorRate,
      costUsd: 0,
      p95Ms: 0,
      lastSeenAt: "",
    })),
    handoffs.map((edge) => ({ ...edge, fromName: edge.from, toName: edge.to })),
  );
  const byId = new Map(agents.map((node) => [node.id, node]));
  const columns: TopologyNode[][] = [];
  for (const row of tree) {
    const node = byId.get(row.agent.key);
    if (node) columns[row.depth] = [...(columns[row.depth] ?? []), node];
  }
  const project = graph.nodes.filter((node) => node.kind === "project");
  if (project.length > 0) columns[0] = [...(columns[0] ?? []), ...project];
  const servers = graph.nodes.filter((node) => node.kind === "mcp");
  return servers.length > 0 ? [...columns, servers] : columns;
}

/** Past 10% errors: the same line the boxes and the Agents page draw. */
function failing(edge: TopologyEdge): boolean {
  return edge.errors !== null && edge.errors > edge.count * AGENT_ERROR_PILL_RATE;
}

/** Each edge's emphasis: handoffs in full, the calls that fail the most as alerts, the other calls quiet. */
function emphasisOf(edges: readonly TopologyEdge[]): EdgeEmphasis[] {
  const alerts = new Set(
    edges
      .map((edge, index) => ({ edge, index }))
      .filter(({ edge }) => edge.kind === "call" && failing(edge))
      .sort(
        (a, b) =>
          (b.edge.errors ?? 0) - (a.edge.errors ?? 0) ||
          (b.edge.errors ?? 0) / b.edge.count - (a.edge.errors ?? 0) / a.edge.count ||
          a.index - b.index,
      )
      .slice(0, MAX_ALERT_EDGES)
      .map(({ index }) => index),
  );
  return edges.map((edge, index) =>
    edge.kind === "handoff" ? "handoff" : alerts.has(index) ? "alert" : "quiet",
  );
}

/** Each column's boxes one under the other, in the middle of the map's height. */
function placeRows(columns: readonly TopologyNode[][], edges: readonly TopologyEdge[]): Cell[] {
  const emphasis = emphasisOf(edges);
  const boxes = columns.map((column) =>
    column.map((node) => {
      const into = emphasis.filter((_, index) => edges[index].to === node.id);
      const ports = into.filter((each) => each !== "quiet").length + Number(into.includes("quiet"));
      const lines = nameLines(node.name, NAME_ROOM, MAX_NAME_LINES);
      return {
        node,
        lines,
        height: Math.max(boxHeight(lines), ports * PORT_GAP),
      };
    }),
  );
  const heights = boxes.map((column) =>
    column.reduce((sum, box) => sum + box.height + TOPOLOGY_BOX.rowGap, -TOPOLOGY_BOX.rowGap),
  );
  const tallest = Math.max(...heights);
  return boxes.flatMap((boxesOf, column) => {
    let y = PADDING.y + (tallest - heights[column]) / 2;
    return boxesOf.map((box): Cell => {
      const cell = { ...box, column, y };
      y += box.height + TOPOLOGY_BOX.rowGap;
      return cell;
    });
  });
}

/** The height that a name and the count under it need. */
function boxHeight(lines: readonly string[]): number {
  return TOPOLOGY_BOX.height + (lines.length - 1) * TOPOLOGY_TEXT.line;
}

function flowsOf(edges: readonly TopologyEdge[], cells: readonly Cell[]): Flow[] {
  const byId = new Map(cells.map((cell) => [cell.node.id, cell]));
  const emphasis = emphasisOf(edges);
  return edges.flatMap((edge, index) => {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (!from || !to || from === to) return [];
    return [
      {
        edge,
        from,
        to,
        emphasis: emphasis[index],
        port: JSON.stringify([edge.to, emphasis[index] === "quiet" ? null : edge.from]),
        direct: to.column === from.column + 1,
        lane: JSON.stringify([edge.from, to.column]),
      },
    ];
  });
}

/** The y of each port: one under the other, around the middle of the box, in the order of their senders. */
function placePorts(flows: readonly Flow[]): Map<string, number> {
  const ports = new Map<string, number>();
  for (const to of new Set(flows.map((flow) => flow.to))) {
    const senders = new Map<string, number[]>();
    for (const flow of flows.filter((each) => each.to === to))
      senders.set(flow.port, [...(senders.get(flow.port) ?? []), middle(flow.from)]);
    const ordered = [...senders]
      .map(([port, ys]) => ({ port, from: ys.reduce((sum, y) => sum + y, 0) / ys.length }))
      .sort((a, b) => a.from - b.from);
    ordered.forEach(({ port }, index) => {
      ports.set(port, middle(to) + (index - (ordered.length - 1) / 2) * PORT_GAP);
    });
  }
  return ports;
}

/** The y where each sender's arrows leave it: its middle, or near it where another sender's arrow arrives. */
function placeExits(
  flows: readonly Flow[],
  ports: ReadonlyMap<string, number>,
): Map<string, number> {
  const exits = new Map<string, number>();
  for (const from of new Set(flows.map((flow) => flow.from))) {
    const beside = flows.filter((flow) => flow.to.column === from.column + 1);
    const own = new Set(beside.filter((flow) => flow.from === from).map((flow) => flow.port));
    const others = beside.filter((flow) => !own.has(flow.port));
    const free = nearest(
      middle(from),
      others.map((flow) => around(at(ports, flow.port))),
      from.y + CLEAR.line,
      from.y + from.height - CLEAR.line,
    );
    exits.set(from.node.id, free ?? middle(from));
  }
  return exits;
}

/**
 * The y of each lane: the free one nearest to where its arrows start, clear of the boxes of the
 * columns it crosses, of the arrows beside it and of the other lanes. The arrows that show
 * without a hover choose first.
 */
function placeLanes(
  flows: readonly Flow[],
  cells: readonly Cell[],
  ports: ReadonlyMap<string, number>,
  exits: ReadonlyMap<string, number>,
): Map<string, number> {
  const lanes = new Map<string, number>();
  const placed: { y: number; first: number; last: number }[] = [];
  const quiet = (flow: Flow) => Number(flow.emphasis === "quiet");
  for (const { lane, from, to } of flows
    .filter((flow) => !flow.direct)
    .sort((a, b) => quiet(a) - quiet(b))) {
    if (lanes.has(lane)) continue;
    // The gaps it runs in: gap n is before column n.
    const first = Math.min(from.column + 1, to.column);
    const last = Math.max(from.column + 1, to.column);
    const taken = [
      ...cells
        .filter(({ column }) => column >= first && column < last)
        .map((cell): Span => [cell.y - CLEAR.above, cell.y + cell.height + CLEAR.below]),
      ...placed
        .filter((other) => other.first <= last && other.last >= first)
        .map(({ y }): Span => [y - LANE_GAP, y + LANE_GAP]),
    ];
    for (const flow of flows) {
      if (flow.from.column === first - 1 && flow.from !== from)
        taken.push(around(at(exits, flow.from.node.id)));
      if (flow.to.column === last) taken.push(around(at(ports, flow.port)));
    }
    const y = nearest(at(exits, from.node.id), taken, PADDING.y / 2) as number;
    lanes.set(lane, y);
    placed.push({ y, first, last });
  }
  return lanes;
}

/**
 * The gap before each column, and one after the last: first the counts of the calls that leave,
 * then the vertical lines, then the counts of what arrives. `right` is where the gap ends and
 * its column starts; `trunks` is the x of each sender's vertical line.
 */
function placeGaps(
  columns: number,
  flows: readonly Flow[],
  ports: ReadonlyMap<string, number>,
  exits: ReadonlyMap<string, number>,
  lanes: ReadonlyMap<string, number>,
): { right: number; trunks: Map<string, number> }[] {
  // How far each sender's line goes up or down: the short ones first, so fewer arrows cross them.
  const reach = Array.from({ length: columns + 1 }, () => new Map<string, number>());
  const turns = (gap: number, sender: string, from: number, to: number) =>
    reach[gap].set(sender, Math.max(reach[gap].get(sender) ?? 0, Math.abs(to - from)));
  for (const { from, to, port, lane, direct } of flows) {
    const sender = from.node.id;
    const way = direct ? at(ports, port) : at(lanes, lane);
    turns(from.column + 1, sender, at(exits, sender), way);
    if (!direct) turns(to.column, sender, way, at(ports, port));
  }
  let x: number = PADDING.x - TOPOLOGY_BOX.width;
  return reach.map((senders, gap) => {
    const leaving = flows.filter((flow) => flow.from.column + 1 === gap);
    const calls = leaving.filter((flow) => flow.emphasis === "quiet");
    const arriving = flows.filter((flow) => flow.to.column === gap);
    const out = calls.length > 0 ? LABEL.gap + widestCount(calls) : 0;
    const bend = senders.size > 0 ? TURN * 2 + (senders.size - 1) * TRUNK_GAP : 0;
    const into = arriving.length > 0 ? widestCount(arriving) + ARROW : 0;
    const between = gap > 0 && gap < columns;
    const spare = between ? Math.max(0, MIN_GAP - out - bend - into) : 0;
    const left = x + TOPOLOGY_BOX.width;
    const ordered = [...senders].sort(([, a], [, b]) => a - b);
    const trunks = new Map(
      ordered.map(([sender], index) => [sender, left + out + spare / 2 + TURN + index * TRUNK_GAP]),
    );
    x = left + out + bend + into + spare;
    return { right: x, trunks };
  });
}

type Span = readonly [from: number, to: number];

/** The y nearest to `wanted` that no span covers; under it before over it. */
function nearest(
  wanted: number,
  taken: readonly Span[],
  min: number,
  max = Number.POSITIVE_INFINITY,
): number | null {
  const free = (y: number) =>
    y >= min && y <= max && !taken.some(([from, to]) => y > from && y < to);
  // The nearest free y is `wanted` itself or an end of a span.
  return (
    [wanted, ...taken.flatMap(([from, to]) => [to, from])]
      .filter(free)
      .sort((a, b) => Math.abs(a - wanted) - Math.abs(b - wanted) || b - a)[0] ?? null
  );
}

/** What an arrow at `y` keeps free beside it. */
function around(y: number): Span {
  return [y - CLEAR.line, y + CLEAR.line];
}

/** The points without the ones that turn nothing. */
function straight(points: readonly Point[]): Point[] {
  const distinct = points.filter(
    (point, index) => point.x !== points[index - 1]?.x || point.y !== points[index - 1]?.y,
  );
  return distinct.filter((point, index) => {
    const [before, after] = [distinct[index - 1], distinct[index + 1]];
    if (!before || !after) return true;
    return (
      !(before.y === point.y && point.y === after.y) &&
      !(before.x === point.x && point.x === after.x)
    );
  });
}

function middle(cell: Cell): number {
  return cell.y + cell.height / 2;
}

function widestCount(flows: readonly Flow[]): number {
  return Math.max(...flows.map(({ edge }) => countWidth(edge.count)));
}

/** About how wide a count is (12px, tabular figures). */
function countWidth(count: number): number {
  return formatInteger(count).length * LABEL.charPx;
}

/** A key this layout set itself: always there. */
function at<V>(map: ReadonlyMap<string, V>, key: string): V {
  const value = map.get(key);
  if (value === undefined) throw new Error(`no ${key} in the topology map`);
  return value;
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}
