/**
 * The Agents pages' view model (RP-28, the approved RP-25 design). Pure: the
 * pages read the rows and the handoffs, and this module decides the tree, the
 * order, the error pill, the tool groups and the handoff map's layout.
 */

import { formatInteger } from "@/lib/synthesis/traces/v2/format";

/** An agent's error rate above this shows a red pill in the list and a red box in the map. */
export const AGENT_ERROR_PILL_RATE = 0.1;
/** Built-in tools kept as their own rows; the rest fold into one "+n more" row. */
export const BUILT_IN_TOOLS_SHOWN = 5;

export interface AgentListEntry {
  key: string;
  displayName: string;
  calls: number;
  errors: number;
  errorRate: number;
  costUsd: number;
  p95Ms: number;
  /** ISO. */
  lastSeenAt: string;
}

export interface Handoff {
  from: string;
  to: string;
  fromName: string;
  toName: string;
  count: number;
}

export type AgentRole = "entry" | "sub-agent";

export interface AgentTreeRow<T extends AgentListEntry = AgentListEntry> {
  agent: T;
  /** 0 for an entry agent; its sub-agents one deeper. Always 0 in a sorted (flat) list. */
  depth: number;
  /** Null when the project has no handoff: a role means nothing then. */
  role: AgentRole | null;
  /** The busiest caller: the row this one nests under. */
  parent: { key: string; name: string; count: number } | null;
  /** The agents this one hands work to, busiest first. */
  callees: string[];
}

export type AgentSortColumn = "name" | "runs" | "cost" | "errorRate" | "p95" | "lastSeen";
export type AgentSort = { id: AgentSortColumn; direction: "asc" | "desc" };

/**
 * The list as a tree: each agent nests under its busiest caller, entry agents
 * (no parent) first by runs, each followed by its sub-agents by runs. A
 * handoff that would close a loop does not nest.
 */
export function agentTree<T extends AgentListEntry>(
  agents: readonly T[],
  handoffs: readonly Handoff[],
): AgentTreeRow<T>[] {
  const byKey = new Map(agents.map((agent) => [agent.key, agent]));
  const listed = handoffs.filter((edge) => byKey.has(edge.from) && byKey.has(edge.to));
  const parents = nestingParents(listed);
  const children = new Map<string, T[]>();
  for (const [child, parent] of parents) {
    const agent = byKey.get(child);
    if (agent) children.set(parent.from, [...(children.get(parent.from) ?? []), agent]);
  }
  const hasHandoffs = listed.length > 0;
  const called = new Set(listed.map((edge) => edge.to));
  const rows: AgentTreeRow<T>[] = [];
  const visit = (agent: T, depth: number) => {
    const parent = parents.get(agent.key);
    rows.push({
      agent,
      depth,
      role: hasHandoffs ? (called.has(agent.key) ? "sub-agent" : "entry") : null,
      parent: parent ? { key: parent.from, name: parent.fromName, count: parent.count } : null,
      callees: listed
        .filter((edge) => edge.from === agent.key)
        .sort((a, b) => b.count - a.count)
        .map((edge) => edge.toName),
    });
    for (const child of byRuns(children.get(agent.key) ?? [])) visit(child, depth + 1);
  };
  for (const root of byRuns(agents.filter((agent) => !parents.has(agent.key)))) visit(root, 0);
  return rows;
}

/** The rows to draw: the tree with no sort; a flat list by the column with one. */
export function sortAgentRows<T extends AgentListEntry>(
  tree: readonly AgentTreeRow<T>[],
  sort: AgentSort | null,
): AgentTreeRow<T>[] {
  if (!sort) return [...tree];
  const value = SORT_VALUES[sort.id];
  const sign = sort.direction === "asc" ? 1 : -1;
  return [...tree]
    .sort((a, b) => {
      const left = value(a.agent);
      const right = value(b.agent);
      const order =
        typeof left === "string" && typeof right === "string"
          ? left.localeCompare(right)
          : Number(left) - Number(right);
      return sign * order || a.agent.key.localeCompare(b.agent.key);
    })
    .map((row) => ({ ...row, depth: 0 }));
}

/** Whether the agent's error rate earns the red pill. */
export function agentErrorPill(errorRate: number): boolean {
  return errorRate > AGENT_ERROR_PILL_RATE;
}

/** The longest handoff chain from the busiest entry agent, as names: "claude → Explore → Plan". */
export function handoffChain(tree: readonly AgentTreeRow[]): string[] {
  let best: string[] = [];
  const path: string[] = [];
  for (const row of tree) {
    path.length = row.depth;
    path.push(row.agent.displayName);
    if (path.length > best.length) best = [...path];
  }
  return best.length > 1 ? best : [];
}

export interface AgentToolEntry {
  /** The name without its `mcp__<server>__` prefix. */
  tool: string;
  /** Null: a built-in tool. */
  server: string | null;
  calls: number;
  errors: number;
  errorRate: number;
  p95Ms: number;
  /** The newest failed call's `error.type`. */
  lastError: string | null;
}

/** One failed call of an agent's tool, newest first per tool (`listAgentToolFailures`). */
export interface AgentToolFailure {
  tool: string;
  server: string | null;
  traceId: string;
  spanId: string;
  at: Date;
  durationMs: number;
  /** The span's `error.type`. */
  errorType: string | null;
  /** `error.message` or `exception.message`, cut to a preview; null when the span has none. */
  message: string | null;
  /** `gen_ai.tool.call.arguments`, cut; null when the span did not capture it. */
  input: string | null;
  /** `gen_ai.tool.call.result`, cut; null when the span did not capture it. */
  output: string | null;
}

/** The key that ties a tool's failed calls to its row: the server, then the name. */
export function toolFailureKey(server: string | null, tool: string): string {
  return `${server ?? ""}|${tool}`;
}

export type AgentToolRow =
  | { kind: "tool"; tool: AgentToolEntry }
  | { kind: "folded"; tools: string[]; calls: number; errors: number; p95Ms: number };

export interface AgentToolGroup {
  /** Null: the built-in tools. */
  server: string | null;
  calls: number;
  errors: number;
  rows: AgentToolRow[];
}

/**
 * The agent's tools grouped by source: each MCP server, busiest first, then
 * the built-in tools. Built-in tools past the busiest few that never failed
 * fold into one row.
 */
export function groupAgentTools(
  tools: readonly AgentToolEntry[],
  shown: number = BUILT_IN_TOOLS_SHOWN,
): AgentToolGroup[] {
  const servers = new Map<string, AgentToolEntry[]>();
  const builtIn: AgentToolEntry[] = [];
  for (const tool of tools) {
    if (tool.server) servers.set(tool.server, [...(servers.get(tool.server) ?? []), tool]);
    else builtIn.push(tool);
  }
  const groups: AgentToolGroup[] = [...servers]
    .map(([server, rows]) => ({
      server,
      ...totals(rows),
      rows: byCalls(rows).map((tool): AgentToolRow => ({ kind: "tool", tool })),
    }))
    .sort((a, b) => b.calls - a.calls || String(a.server).localeCompare(String(b.server)));
  if (builtIn.length === 0) return groups;
  const ordered = byCalls(builtIn);
  const kept = ordered.filter((tool, index) => index < shown || tool.errors > 0);
  const rest = ordered.filter((tool) => !kept.includes(tool));
  const rows: AgentToolRow[] = (rest.length > 1 ? kept : ordered).map((tool) => ({
    kind: "tool",
    tool,
  }));
  if (rest.length > 1) {
    rows.push({
      kind: "folded",
      tools: rest.map((tool) => tool.tool),
      calls: rest.reduce((sum, tool) => sum + tool.calls, 0),
      errors: rest.reduce((sum, tool) => sum + tool.errors, 0),
      p95Ms: Math.max(...rest.map((tool) => tool.p95Ms)),
    });
  }
  return [...groups, { server: null, ...totals(builtIn), rows }];
}

export interface MapNode {
  key: string;
  name: string;
  /** The name as the box shows it: whole on up to five lines, else its start and its end. */
  lines: string[];
  runs: number;
  failing: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MapPoint {
  x: number;
  y: number;
}

export interface MapEdge {
  from: string;
  to: string;
  count: number;
  /** Stroke width in px. */
  width: number;
  /** The arrow, as horizontal and vertical segments from the caller's box to the callee's. */
  points: MapPoint[];
  /** The box of the count, over the arrow's last segment. */
  label: { x: number; y: number; width: number; height: number };
}

export interface HandoffMapLayout {
  nodes: MapNode[];
  edges: MapEdge[];
  width: number;
  height: number;
}

/** The height of one line of a name, and of the runs under it. */
export const MAP_LINE = 13;

const MAP = {
  rowGap: 20,
  minWidth: 96,
  maxWidth: 120,
  /** Between a box's edge and its text. */
  inset: 6,
  maxLines: 5,
  minStroke: 1,
  maxStroke: 6,
  padding: 8,
  /** Between two arrows that reach one box: room for a count. */
  portGap: 20,
  labelHeight: 10,
  /** The room where the arrows turn, at least, and between two turns. */
  minBend: 24,
  trunkGap: 7,
  /** After the count: the arrowhead. */
  arrow: 12,
  /** Under the boxes, per arrow that does not go to the next column. */
  laneGap: 9,
} as const;

/**
 * The handoff map, left to right: a column per tree depth, an agent's box as
 * wide as its runs, an edge's width by its handoffs, a box red past the error
 * pill rate. Empty with no handoff: the page hides the card then.
 *
 * Between two columns the arrows first turn, each caller on its own vertical
 * line, then go straight to their box with the count above: so no arrow crosses
 * a count. An arrow that skips a column or goes back passes under the boxes.
 */
export function handoffMapLayout(
  tree: readonly AgentTreeRow[],
  handoffs: readonly Handoff[],
): HandoffMapLayout {
  const keys = new Set(tree.map((row) => row.agent.key));
  const edges = handoffs.filter((edge) => keys.has(edge.from) && keys.has(edge.to));
  if (edges.length === 0) return { nodes: [], edges: [], width: 0, height: 0 };
  const linked = new Set(edges.flatMap((edge) => [edge.from, edge.to]));
  const rows = tree.filter((row) => linked.has(row.agent.key));
  const maxRuns = Math.max(1, ...rows.map((row) => row.agent.calls));
  const maxCount = Math.max(1, ...edges.map((edge) => edge.count));
  const depthOf = new Map(rows.map((row) => [row.agent.key, row.depth]));
  const columnCount = Math.max(...depthOf.values()) + 1;

  const columns = Array.from({ length: columnCount }, (_, depth) =>
    rows
      .filter((row) => row.depth === depth)
      .map(({ agent }) => {
        const share = agent.calls / maxRuns;
        const width = Math.round(MAP.minWidth + (MAP.maxWidth - MAP.minWidth) * share);
        const lines = nameLines(agent.displayName, width - MAP.inset * 2);
        const callers = edges.filter((edge) => edge.to === agent.key).length;
        const text = (lines.length + 1) * MAP_LINE + MAP.inset * 2;
        return { agent, width, lines, height: Math.max(text, callers * MAP.portGap) };
      }),
  );
  const columnWidth = columns.map((column) => Math.max(0, ...column.map((cell) => cell.width)));
  const columnHeight = columns.map(
    (column) =>
      column.reduce((sum, cell) => sum + cell.height, 0) + MAP.rowGap * (column.length - 1),
  );
  const boxesHeight = Math.max(...columnHeight) + MAP.padding * 2;

  // The gap before each column, and one after the last: the lines its arrows turn on.
  const toNext = (edge: Handoff) => at(depthOf, edge.to) === at(depthOf, edge.from) + 1;
  const trunks = Array.from({ length: columnCount + 1 }, () => [] as string[]);
  const trunkAt = (gap: number, key: string) => {
    if (!trunks[gap].includes(key)) trunks[gap].push(key);
  };
  for (const row of rows) {
    for (const edge of edges.filter(({ from }) => from === row.agent.key)) {
      trunkAt(row.depth + 1, outOf(edge));
      if (!toNext(edge)) trunkAt(at(depthOf, edge.to), into(edge));
    }
  }
  const bend = trunks.map((gap) =>
    gap.length === 0 ? 0 : Math.max(MAP.minBend, (gap.length + 1) * MAP.trunkGap),
  );
  const labelRoom = trunks.map((_, gap) =>
    Math.max(
      0,
      ...edges
        .filter((edge) => at(depthOf, edge.to) === gap)
        .map((edge) => countWidth(edge.count) + MAP.arrow),
    ),
  );
  const gapX: number[] = [];
  let x: number = MAP.padding;
  for (let gap = 0; gap <= columnCount; gap++) {
    gapX.push(x);
    x += bend[gap] + labelRoom[gap] + (columnWidth[gap] ?? 0);
  }
  const trunkX = (gap: number, key: string) =>
    gapX[gap] +
    (bend[gap] - (trunks[gap].length - 1) * MAP.trunkGap) / 2 +
    trunks[gap].indexOf(key) * MAP.trunkGap;

  const nodes = columns.flatMap((column, depth) => {
    const left = gapX[depth] + bend[depth] + labelRoom[depth];
    let y = (boxesHeight - columnHeight[depth]) / 2;
    return column.map(({ agent, width, height, lines }): MapNode => {
      const top = y;
      y += height + MAP.rowGap;
      return {
        key: agent.key,
        name: agent.displayName,
        lines,
        runs: agent.calls,
        failing: agentErrorPill(agent.errorRate),
        x: left + (columnWidth[depth] - width) / 2,
        y: top,
        width,
        height,
      };
    });
  });
  const nodeOf = new Map(nodes.map((node) => [node.key, node]));

  // The arrows into one box reach it one under the other, in the order of their callers.
  const portY = (edge: Handoff) => {
    const to = at(nodeOf, edge.to);
    const callers = edges
      .filter((other) => other.to === edge.to)
      .sort(
        (a, b) =>
          Number(toNext(b)) - Number(toNext(a)) ||
          middle(at(nodeOf, a.from)) - middle(at(nodeOf, b.from)),
      );
    return middle(to) + (callers.indexOf(edge) - (callers.length - 1) / 2) * MAP.portGap;
  };
  const lanes = edges.filter((edge) => !toNext(edge));
  const laneY = (edge: Handoff) => boxesHeight + lanes.indexOf(edge) * MAP.laneGap;

  return {
    nodes,
    edges: edges.map((edge) => {
      const from = at(nodeOf, edge.from);
      const to = at(nodeOf, edge.to);
      const gap = at(depthOf, edge.to);
      const exit = at(depthOf, edge.from) + 1;
      const end = portY(edge);
      const stroke = MAP.minStroke + (MAP.maxStroke - MAP.minStroke) * (edge.count / maxCount);
      const width = Math.round(stroke * 10) / 10;
      const exitX = trunkX(exit, outOf(edge));
      const points: MapPoint[] = [
        { x: from.x + from.width, y: middle(from) },
        { x: exitX, y: middle(from) },
      ];
      if (toNext(edge)) {
        points.push({ x: exitX, y: end });
      } else {
        const entryX = trunkX(gap, into(edge));
        points.push(
          { x: exitX, y: laneY(edge) },
          { x: entryX, y: laneY(edge) },
          { x: entryX, y: end },
        );
      }
      points.push({ x: to.x - 2, y: end });
      return {
        from: edge.from,
        to: edge.to,
        count: edge.count,
        width,
        points,
        label: {
          x: gapX[gap] + bend[gap],
          y: end - width / 2 - 2 - MAP.labelHeight,
          width: countWidth(edge.count),
          height: MAP.labelHeight,
        },
      };
    }),
    width: x + MAP.padding,
    height: boxesHeight + lanes.length * MAP.laneGap,
  };
}

/**
 * About how wide a name is in the map, in px (11px semibold): the layout has no page to measure
 * in, so each kind of letter counts a little more than it takes.
 */
export function mapTextWidth(text: string): number {
  let width = 0;
  for (const char of text) {
    if (/[ iIjl.,:;'|!()[\]]/.test(char)) width += 3.6;
    else if (/[frt\-/]/.test(char)) width += 4.8;
    else if (/[mwMW…@%&]/.test(char)) width += 10.4;
    else if (/[A-Z]/.test(char)) width += 8;
    else if (/[\x20-\x7e]/.test(char)) width += 6.8;
    else width += 12;
  }
  return width;
}

// — Helpers ——————————————————————————————————————————————————————————————————

const SORT_VALUES: Record<AgentSortColumn, (agent: AgentListEntry) => string | number> = {
  name: (agent) => agent.displayName.toLowerCase(),
  runs: (agent) => agent.calls,
  cost: (agent) => agent.costUsd,
  errorRate: (agent) => agent.errorRate,
  p95: (agent) => agent.p95Ms,
  lastSeen: (agent) => Date.parse(agent.lastSeenAt),
};

/** A key of the map's own rows: always there. */
function at<V>(map: ReadonlyMap<string, V>, key: string): V {
  const value = map.get(key);
  if (value === undefined) throw new Error(`no agent ${key} in the handoff map`);
  return value;
}

function middle(node: MapNode): number {
  return node.y + node.height / 2;
}

/** The vertical line a caller's arrows leave on, shared by all of them. */
function outOf(edge: Handoff): string {
  return JSON.stringify([edge.from]);
}

/** The vertical line an arrow that passed under the boxes comes up on. */
function into(edge: Handoff): string {
  return JSON.stringify([edge.from, edge.to]);
}

/** About how wide a count is in the map (10px, tabular figures). */
function countWidth(count: number): number {
  return formatInteger(count).length * 6.2;
}

/** A name on as many lines as it needs, up to the box's; a longer one loses its middle. */
function nameLines(name: string, width: number): string[] {
  const whole = wrapName(name, width);
  if (whole.length <= MAP.maxLines) return whole;
  const chars = [...name];
  for (let kept = chars.length - 1; kept > 0; kept--) {
    const head = chars.slice(0, Math.ceil(kept / 2)).join("");
    const tail = chars.slice(chars.length - Math.floor(kept / 2)).join("");
    const lines = wrapName(`${head.trimEnd()}… ${tail.trimStart()}`, width);
    if (lines.length <= MAP.maxLines) return lines;
  }
  return ["…"];
}

/** Breaks between words, and after the _, -, . or / of an id; inside a word only when it must. */
function wrapName(name: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const part of name.match(/\s+|[^\s_\-./]*[_\-./]+|[^\s_\-./]+/g) ?? []) {
    if (mapTextWidth(line + part.trimEnd()) <= width) {
      line += part;
      continue;
    }
    if (line.trim()) lines.push(line.trim());
    line = "";
    for (const char of part.trimStart()) {
      if (mapTextWidth(line + char) > width) {
        lines.push(line);
        line = "";
      }
      line += char;
    }
  }
  if (line.trim()) lines.push(line.trim());
  return lines;
}

/** Each agent's busiest caller, taken busiest handoff first, skipping one that closes a loop. */
function nestingParents(handoffs: readonly Handoff[]): Map<string, Handoff> {
  const parents = new Map<string, Handoff>();
  const ordered = [...handoffs].sort(
    (a, b) => b.count - a.count || a.from.localeCompare(b.from) || a.to.localeCompare(b.to),
  );
  for (const edge of ordered) {
    if (parents.has(edge.to) || closesLoop(parents, edge)) continue;
    parents.set(edge.to, edge);
  }
  return parents;
}

function closesLoop(parents: ReadonlyMap<string, Handoff>, edge: Handoff): boolean {
  let at: string | undefined = edge.from;
  while (at !== undefined) {
    if (at === edge.to) return true;
    at = parents.get(at)?.from;
  }
  return false;
}

function byRuns<T extends AgentListEntry>(agents: readonly T[]): T[] {
  return [...agents].sort((a, b) => b.calls - a.calls || a.key.localeCompare(b.key));
}

function byCalls(tools: readonly AgentToolEntry[]): AgentToolEntry[] {
  return [...tools].sort((a, b) => b.calls - a.calls || a.tool.localeCompare(b.tool));
}

function totals(tools: readonly AgentToolEntry[]): { calls: number; errors: number } {
  return {
    calls: tools.reduce((sum, tool) => sum + tool.calls, 0),
    errors: tools.reduce((sum, tool) => sum + tool.errors, 0),
  };
}
