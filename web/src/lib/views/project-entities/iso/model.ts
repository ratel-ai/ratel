import type { EvalCorrectness } from "../systems-facts";
import type { Topology, TopologyEdge, TopologyNode, TopologyNodeKind } from "../topology";
import { HEALTH_LINES } from "../topology-view";
import { grouped, sum } from "./collections";

/**
 * What the isometric map draws of a project's graph: the systems with the quiet ones folded into
 * "+N more", the plates they stand on, the lines between them, and the parts of the map that no
 * line and no plate joins. Pure, and the same for the same graph in another order.
 */

/** Why a system needs a look. */
export type LookReason = "failures" | "time" | "evals";

export interface MapSystem {
  id: string;
  kind: TopologyNodeKind;
  name: string;
  count: number;
  unit: "run" | "call";
  /** The plate it stands on; null for a last system, which stands on the floor. */
  plate: string | null;
  errorRate: number;
  costUsd: number | null;
  p95Ms: number | null;
  evals: EvalCorrectness | null;
  unhealthy: boolean;
  reason: LookReason | null;
  /** The systems a "+N more" stands for; null for a system. */
  folded: readonly TopologyNode[] | null;
}

export interface MapLine {
  id: string;
  kind: TopologyEdge["kind"];
  from: string;
  to: string;
  count: number;
  errors: number | null;
}

export interface MapPlate {
  id: string;
  clients: boolean;
  title: string;
}

export interface MapPart {
  /** Its plates, from the back to the front. */
  plates: MapPlate[];
  /** In the order they are seated. */
  systems: MapSystem[];
  lines: MapLine[];
  /** How far each system is from the start of its chain. */
  stage: ReadonlyMap<string, number>;
}

export interface SystemsMap {
  systems: MapSystem[];
  lines: MapLine[];
  /** The largest first. */
  parts: MapPart[];
  system(id: string): MapSystem | undefined;
  line(id: string): MapLine | undefined;
  /** All systems and lines before and after a system or a line, itself included. */
  path(id: string): Set<string>;
}

export const CLIENTS_PLATE = "clients";
export const NO_REPO_PLATE = "no-repo";
/** The blocks of a plate, "+N more" included. */
export const MAX_PER_PLATE = 12;
/** A plate with this many systems or fewer keeps all of them. */
const FOLD_ABOVE = 6;
/** A quiet system has less than this share of the volume of its plate, and a quiet agent fewer runs. */
const QUIET = { share: 0.005, runs: 15 } as const;

export function systemsMap(graph: Topology): SystemsMap {
  const { systems, standsFor } = foldedSystems(graph.nodes);
  const byId = new Map(systems.map((system) => [system.id, system]));
  const lines = mergedLines(graph.edges, standsFor);
  const lineById = new Map(lines.map((line) => [line.id, line]));
  return {
    systems,
    lines,
    parts: partsOf(systems, lines),
    system: (id) => byId.get(id),
    line: (id) => lineById.get(id),
    path: (id) => pathOf(lines, lineById.get(id), id),
  };
}

/** A server or a provider with no repository. */
export function isLast(system: Pick<MapSystem, "plate">): boolean {
  return system.plate === null;
}

/** The reason furthest past its red line. Evals have no ratio to compare, so they come last. */
export function lookReason(
  node: Pick<TopologyNode, "unhealthy" | "errorRate" | "p95Ms" | "evals">,
): LookReason | null {
  if (!node.unhealthy) return null;
  const failures = node.errorRate / HEALTH_LINES.errorRate.failing;
  const time = (node.p95Ms ?? 0) / HEALTH_LINES.p95Ms.failing;
  if (failures >= 1 && failures >= time) return "failures";
  if (time >= 1) return "time";
  return node.evals ? "evals" : null;
}

// — Helpers ——————————————————————————————————————————————————————————————————

const RUNS: ReadonlySet<TopologyNodeKind> = new Set(["agent", "workflow", "task"]);

function plateOf(node: TopologyNode): string | null {
  if (node.kind === "client") return CLIENTS_PLATE;
  if (node.repo !== null) return `repo:${node.repo}`;
  return node.kind === "mcp" || node.kind === "llm" ? null : NO_REPO_PLATE;
}

function foldedSystems(nodes: readonly TopologyNode[]): {
  systems: MapSystem[];
  /** Each folded system, and the "+N more" that has its lines. */
  standsFor: Map<string, string>;
} {
  const standsFor = new Map<string, string>();
  const systems: MapSystem[] = [];
  for (const [plate, members] of grouped(busiestFirst(nodes), plateOf)) {
    const folded = plate === null ? [] : foldedOn(members);
    const gone = new Set(folded.map((node) => node.id));
    for (const node of members) if (!gone.has(node.id)) systems.push(systemOf(node, plate));
    if (plate === null || folded.length === 0) continue;
    const id = `more:${plate}`;
    for (const node of folded) standsFor.set(node.id, id);
    systems.push(moreOf(id, plate, folded));
  }
  return { systems, standsFor };
}

/** The systems of a full plate that "+N more" stands for: the quiet ones, then what has no room. */
function foldedOn(members: readonly TopologyNode[]): TopologyNode[] {
  if (members.length <= FOLD_ABOVE) return [];
  const volume = sum(members.map((node) => node.count));
  const quiet = members.filter(
    (node) =>
      !node.unhealthy &&
      node.count < volume * QUIET.share &&
      (!RUNS.has(node.kind) || node.count < QUIET.runs),
  );
  const folded = new Set(quiet.length > 1 ? quiet : []);
  const kept = members
    .filter((node) => !folded.has(node))
    .sort((a, b) => Number(b.unhealthy) - Number(a.unhealthy));
  const room = MAX_PER_PLATE - (folded.size > 0 || kept.length > MAX_PER_PLATE ? 1 : 0);
  for (const node of kept.slice(room)) folded.add(node);
  return members.filter((node) => folded.has(node));
}

function systemOf(node: TopologyNode, plate: string | null): MapSystem {
  const { id, kind, name, count, errorRate, costUsd, p95Ms, evals, unhealthy } = node;
  return {
    id,
    kind,
    name,
    count,
    unit: RUNS.has(kind) ? "run" : "call",
    plate,
    errorRate,
    costUsd,
    p95Ms,
    evals,
    unhealthy,
    reason: lookReason(node),
    folded: null,
  };
}

function moreOf(id: string, plate: string, folded: readonly TopologyNode[]): MapSystem {
  const count = sum(folded.map((node) => node.count));
  const priced = folded.flatMap((node) => (node.costUsd === null ? [] : [node.costUsd]));
  return {
    id,
    kind: folded[0]!.kind,
    name: `+${folded.length} more`,
    count,
    unit: folded.every((node) => RUNS.has(node.kind)) ? "run" : "call",
    plate,
    errorRate: count === 0 ? 0 : sum(folded.map((node) => node.errorRate * node.count)) / count,
    costUsd: priced.length === 0 ? null : sum(priced),
    // The p95 of a group is not in the p95s of its members.
    p95Ms: null,
    evals: null,
    unhealthy: false,
    reason: null,
    folded,
  };
}

/** The lines of a folded system go to its "+N more", summed. A handoff to itself has none. */
function mergedLines(
  edges: readonly TopologyEdge[],
  standsFor: ReadonlyMap<string, string>,
): MapLine[] {
  const lines = new Map<string, MapLine>();
  for (const edge of [...edges].sort(byVolume)) {
    const from = standsFor.get(edge.from) ?? edge.from;
    const to = standsFor.get(edge.to) ?? edge.to;
    if (from === to) continue;
    const id = `${from}>${to}`;
    const line = lines.get(id);
    if (!line)
      lines.set(id, { id, kind: edge.kind, from, to, count: edge.count, errors: edge.errors });
    else {
      line.count += edge.count;
      if (edge.errors !== null) line.errors = (line.errors ?? 0) + edge.errors;
    }
  }
  return [...lines.values()].sort(byVolume);
}

function partsOf(systems: readonly MapSystem[], lines: readonly MapLine[]): MapPart[] {
  const partOf = joined(systems, lines);
  const lined = new Set(lines.flatMap((line) => [line.from, line.to]));
  const plates = platesOf(systems);
  const alone = (system: MapSystem) => isLast(system) && !lined.has(system.id);
  const parts = [
    ...grouped(
      systems.filter((system) => !alone(system)),
      (system) => partOf(system.id),
    ),
  ]
    .map(([part, members]) => ({
      part,
      members,
      own: lines.filter((line) => partOf(line.from) === part),
    }))
    .sort(
      (a, b) =>
        callsOf(b.own) - callsOf(a.own) ||
        b.members.length - a.members.length ||
        a.part.localeCompare(b.part),
    );
  // A last system that nothing calls stands with the ones of the largest part.
  const lonely = systems.filter(alone);
  if (lonely.length > 0 && parts.length === 0) parts.push({ part: "", members: [], own: [] });
  parts[0]?.members.push(...lonely);
  return parts.map(({ members, own }) => {
    const stage = stagesOf(members, own);
    const order = (system: MapSystem) => stage.get(system.id) ?? 0;
    return {
      plates: plates.filter((plate) => members.some((system) => system.plate === plate.id)),
      // The order of the plan: a system with no line after the others, "+N more" after its column.
      systems: [...members].sort(
        (a, b) =>
          Number(!lined.has(a.id)) - Number(!lined.has(b.id)) ||
          order(a) - order(b) ||
          Number(a.folded !== null) - Number(b.folded !== null) ||
          b.count - a.count ||
          a.id.localeCompare(b.id),
      ),
      lines: own,
      stage,
    };
  });
}

/** Which systems a line or a plate joins: each system's part, named after its smallest member. */
function joined(systems: readonly MapSystem[], lines: readonly MapLine[]): (id: string) => string {
  const parent = new Map(systems.map((system) => [system.id, system.id]));
  const root = (id: string): string => {
    const up = parent.get(id) ?? id;
    return up === id ? id : root(up);
  };
  const join = (a: string, b: string) => {
    const [first, second] = [root(a), root(b)].sort();
    parent.set(second!, first!);
  };
  for (const line of lines) join(line.from, line.to);
  for (const [plate, members] of grouped(systems, (system) => system.plate))
    if (plate !== null) for (const member of members) join(members[0]!.id, member.id);
  return root;
}

/** The clients first, then the repositories, the busiest first, then the callers with none. */
function platesOf(systems: readonly MapSystem[]): MapPlate[] {
  const rank = (id: string) => (id === CLIENTS_PLATE ? 0 : id === NO_REPO_PLATE ? 2 : 1);
  return [
    ...grouped(
      systems.filter((system) => system.plate !== null),
      (s) => s.plate as string,
    ),
  ]
    .map(([id, members]) => ({ id, volume: sum(members.map((system) => system.count)) }))
    .sort((a, b) => rank(a.id) - rank(b.id) || b.volume - a.volume || a.id.localeCompare(b.id))
    .map(({ id }) => ({
      id,
      clients: id === CLIENTS_PLATE,
      title:
        id === CLIENTS_PLATE
          ? "MCP clients"
          : id === NO_REPO_PLATE
            ? "No linked repository"
            : id.slice("repo:".length),
    }));
}

/**
 * The longest way from a start to each system. A line that closes a cycle does not count: the
 * busiest lines come first, so a quiet way back never decides who stands in front.
 */
function stagesOf(systems: readonly MapSystem[], lines: readonly MapLine[]): Map<string, number> {
  const next = new Map<string, string[]>();
  const reaches = (from: string, to: string): boolean => {
    const seen = new Set<string>();
    const open = [from];
    for (let id = open.pop(); id !== undefined; id = open.pop()) {
      if (id === to) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      open.push(...(next.get(id) ?? []));
    }
    return false;
  };
  const forward = lines.filter((line) => {
    if (reaches(line.to, line.from)) return false;
    next.set(line.from, [...(next.get(line.from) ?? []), line.to]);
    return true;
  });
  const stage = new Map(systems.map((system) => [system.id, 0]));
  for (let moved = true; moved; ) {
    moved = false;
    for (const { from, to } of forward) {
      const after = stage.get(from)! + 1;
      if (stage.get(to)! >= after) continue;
      stage.set(to, after);
      moved = true;
    }
  }
  return stage;
}

function pathOf(lines: readonly MapLine[], line: MapLine | undefined, id: string): Set<string> {
  const path = new Set([id]);
  const walk = (start: string, near: "from" | "to", far: "from" | "to") => {
    const open = [start];
    for (let at = open.pop(); at !== undefined; at = open.pop()) {
      path.add(at);
      for (const one of lines) {
        if (one[near] !== at || path.has(one.id)) continue;
        path.add(one.id);
        open.push(one[far]);
      }
    }
  };
  walk(line?.from ?? id, "to", "from");
  walk(line?.to ?? id, "from", "to");
  return path;
}

const callsOf = (lines: readonly MapLine[]): number =>
  sum(lines.filter((line) => line.kind !== "handoff").map((line) => line.count));

function byVolume(a: TopologyEdge, b: TopologyEdge): number {
  return b.count - a.count || a.from.localeCompare(b.from) || a.to.localeCompare(b.to);
}

function busiestFirst(nodes: readonly TopologyNode[]): TopologyNode[] {
  return [...nodes].sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
}
