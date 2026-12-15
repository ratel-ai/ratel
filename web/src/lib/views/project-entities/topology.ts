import type { McpRole } from "@/lib/ingest/otlp/dimensions";
import type { getDb } from "@/lib/platform/db/client";
import { overrideView } from "../agents/domain/overrides";
import { rateOf } from "../agents/domain/types";
import type { AgentStore } from "../agents/ports/store";
import { listMcpServers, type McpServerList, type McpServerWindow } from "../mcp-servers/queries";
import { AGENT_ERROR_PILL_RATE, type Handoff } from "./agents-model";
import { type AgentMcpCalls, type EntityWindow, listAgentMcpCalls } from "./queries";
import { type EvalCorrectness, postgresSystemFacts, type SystemFacts } from "./systems-facts";
import { postgresSystems, type SystemsRows } from "./systems-reads";

/**
 * The topology of a project: its systems (agents, workflows, MCP servers, LLM providers and the
 * MCP clients that call the servers), who hands work to whom and who calls what, in one bounded
 * graph. Each node knows its GitHub repository, its cost, its p95 time and its eval correctness
 * where Ratel has them.
 */

/** `task` is drawn and listed, but no read gives one yet. */
export type TopologyNodeKind = "agent" | "workflow" | "task" | "mcp" | "llm" | "client" | "project";

export interface TopologyNode {
  /** Unique in the graph: an agent and a server can share a key. */
  id: string;
  kind: TopologyNodeKind;
  /** The agent's or the server's key; empty for the project. */
  key: string;
  name: string;
  /** Runs of an agent; calls of a server; calls the project makes with no agent. */
  count: number;
  errorRate: number;
  /** Past the old map's error line (10%). */
  failing: boolean;
  /** Past a red line of the card: failures, p95 time or eval correctness (`HEALTH_LINES`). */
  unhealthy: boolean;
  /** The linked GitHub repository, `owner/name`; null: none. */
  repo: string | null;
  /** USD in the window from the cost pipeline; null: no priced call. */
  costUsd: number | null;
  /** The p95 time of a run or a call, in ms; null where Ratel does not measure one. */
  p95Ms: number | null;
  /** The newest eval run of its code agent in the window; null: none. */
  evals: EvalCorrectness | null;
}

export interface TopologyEdge {
  /** `llm`: an agent's model calls; `client`: an MCP client's calls to a server. */
  kind: "handoff" | "call" | "llm" | "client";
  /** Node ids. */
  from: string;
  to: string;
  count: number;
  /** Null for a handoff: it keeps no errors of its own. */
  errors: number | null;
}

export interface Topology {
  nodes: TopologyNode[];
  edges: TopologyEdge[];
  /** The nodes the caps left out. `atLeast`: the reads were cut too, so there are more. */
  omitted: {
    agents: number;
    servers: number;
    providers: number;
    clients: number;
    atLeast: boolean;
  };
}

export interface TopologyRows {
  agents: readonly {
    key: string;
    displayName: string;
    calls: number;
    errorRate: number;
    workflow?: boolean;
    p95Ms?: number;
  }[];
  handoffs: readonly Handoff[];
  servers: readonly {
    key: string;
    role: McpRole;
    displayName: string;
    calls: number;
    errorRate: number;
    p95Ms?: number;
  }[];
  calls: readonly AgentMcpCalls[];
  hidden: ReadonlySet<string>;
  names: ReadonlyMap<string, string>;
  /** Source key to target key. */
  merges?: ReadonlyMap<string, string>;
  systems?: SystemsRows;
  facts?: SystemFacts;
}

/**
 * What `readTopology` reads. `mcp` defaults to the Postgres reads on `db`; `topology-reads.ts`
 * gives the ones from ClickHouse when the deployment can read it (RTL-18).
 */
export interface TopologyDeps {
  agents: AgentStore;
  db: Pick<ReturnType<typeof getDb>, "execute">;
  mcp?: {
    servers: (projectId: string, window: McpServerWindow) => Promise<McpServerList>;
    calls: (
      projectId: string,
      window: EntityWindow,
      merges: ReadonlyMap<string, string>,
    ) => Promise<AgentMcpCalls[]>;
  };
  /** The providers and the MCP clients; Postgres on `db` by default. */
  systems?: (projectId: string, window: EntityWindow) => Promise<SystemsRows>;
  /** Repositories, evals and cost; Postgres on `db` by default. */
  facts?: (projectId: string, window: EntityWindow) => Promise<SystemFacts>;
}

/** The caps of the graph: the isometric map draws them all. */
export const MAX_MAP_AGENTS = 24;
export const MAX_MAP_SERVERS = 12;
export const MAX_MAP_PROVIDERS = 6;
export const MAX_MAP_CLIENTS = 10;
/** The caps of the flat map (`flatTopology`), which has less room. */
export const MAX_TOPOLOGY_AGENTS = 12;
export const MAX_TOPOLOGY_SERVERS = 8;
/** The row limit of `readActivity` and `listMcpServers`. */
const READ_LIMIT = 200;
const PROJECT_NODE_ID = "project";

export async function readTopology(
  projectId: string,
  window: EntityWindow,
  deps: TopologyDeps,
): Promise<Topology> {
  const mcpReads = deps.mcp ?? {
    servers: (id: string, at: McpServerWindow) => listMcpServers(id, at, deps.db),
    calls: (id: string, at: EntityWindow, merges: ReadonlyMap<string, string>) =>
      listAgentMcpCalls(id, at, merges, deps.db),
  };
  const view = overrideView(await deps.agents.listOverrides(projectId));
  // At once: the ClickHouse reads run in parallel. The reads of Postgres share `db`, a bounded
  // transaction, whose client queues them and runs one at a time.
  // Hidden agents count against the read's limit; the model drops them.
  const [{ agents, handoffs }, mcp, calls, systems, facts] = await Promise.all([
    deps.agents.readActivity(projectId, window, { showHidden: true }),
    mcpReads.servers(projectId, window),
    mcpReads.calls(projectId, window, view.merges),
    (deps.systems ?? postgresSystems(deps.db))(projectId, window),
    (deps.facts ?? postgresSystemFacts(deps.db))(projectId, window),
  ]);
  return topologyModel({
    agents,
    handoffs,
    servers: mcp.servers,
    calls,
    hidden: view.hidden,
    names: view.names,
    merges: view.merges,
    systems,
    facts,
  });
}

/** The graph of the rows: hidden agents dropped, both roles of a server as one node, nodes capped busiest first. */
export function topologyModel(rows: TopologyRows): Topology {
  const systems = mergedSystems(rows);
  const agents = busiestFirst(agentNodes(rows, systems));
  const servers = busiestFirst(serverNodes(rows));
  const providers = busiestFirst(providerNodes(systems));
  const clients = busiestFirst(clientNodes(systems));
  const project = projectNode(rows.calls, systems.providerCalls);
  const nodes = [
    ...(project ? [project] : []),
    ...agents.slice(0, MAX_MAP_AGENTS),
    ...servers.slice(0, MAX_MAP_SERVERS),
    ...providers.slice(0, MAX_MAP_PROVIDERS),
    ...clients.slice(0, MAX_MAP_CLIENTS),
  ];
  const drawn = new Set(nodes.map((node) => node.id));
  return {
    nodes,
    edges: edgesOf(rows, systems).filter((edge) => drawn.has(edge.from) && drawn.has(edge.to)),
    omitted: {
      agents: Math.max(0, agents.length - MAX_MAP_AGENTS),
      servers: Math.max(0, servers.length - MAX_MAP_SERVERS),
      providers: Math.max(0, providers.length - MAX_MAP_PROVIDERS),
      clients: Math.max(0, clients.length - MAX_MAP_CLIENTS),
      atLeast: rows.agents.length >= READ_LIMIT || rows.servers.length >= READ_LIMIT,
    },
  };
}

/**
 * The graph the flat map draws: its agents (a workflow as an agent), MCP servers and the project,
 * with the handoffs and the MCP calls. The isometric map draws the whole graph.
 */
export function flatTopology(graph: Topology): Topology {
  const asFlat = graph.nodes
    .filter((node) => FLAT_KINDS.has(node.kind))
    .map((node) => (node.kind === "workflow" ? { ...node, kind: "agent" as const } : node));
  const agents = asFlat.filter((node) => node.kind === "agent");
  const servers = asFlat.filter((node) => node.kind === "mcp");
  const kept = new Set([
    ...agents.slice(0, MAX_TOPOLOGY_AGENTS).map((node) => node.id),
    ...servers.slice(0, MAX_TOPOLOGY_SERVERS).map((node) => node.id),
  ]);
  const nodes = asFlat.filter((node) => node.kind === "project" || kept.has(node.id));
  const drawn = new Set(nodes.map((node) => node.id));
  return {
    nodes,
    edges: graph.edges.filter(
      (edge) =>
        (edge.kind === "handoff" || edge.kind === "call") &&
        drawn.has(edge.from) &&
        drawn.has(edge.to),
    ),
    omitted: {
      ...graph.omitted,
      agents: graph.omitted.agents + Math.max(0, agents.length - MAX_TOPOLOGY_AGENTS),
      servers: graph.omitted.servers + Math.max(0, servers.length - MAX_TOPOLOGY_SERVERS),
    },
  };
}

const FLAT_KINDS: ReadonlySet<TopologyNodeKind> = new Set(["agent", "workflow", "mcp", "project"]);

/**
 * What a node shows as unhealthy: a share of failures, a p95 time or an eval correctness past
 * its red line (the card's chips use the same lines).
 */
export const HEALTH_LINES = {
  /** Failure share: watch from, failing from. */
  errorRate: { watch: 0.02, failing: 0.05 },
  /** p95 in ms: watch from, failing from. */
  p95Ms: { watch: 10_000, failing: 30_000 },
  /** Eval correctness: healthy from, watch from; failing below. */
  evals: { healthy: 0.9, watch: 0.75 },
} as const;

export type HealthTone = "ok" | "watch" | "failing" | "none";

export function errorTone(rate: number): HealthTone {
  if (rate >= HEALTH_LINES.errorRate.failing) return "failing";
  return rate >= HEALTH_LINES.errorRate.watch ? "watch" : "ok";
}

export function p95Tone(ms: number | null): HealthTone {
  if (ms === null) return "none";
  if (ms >= HEALTH_LINES.p95Ms.failing) return "failing";
  return ms >= HEALTH_LINES.p95Ms.watch ? "watch" : "ok";
}

export function evalTone(evals: EvalCorrectness | null): HealthTone {
  if (evals === null) return "none";
  if (evals.correct >= HEALTH_LINES.evals.healthy) return "ok";
  return evals.correct >= HEALTH_LINES.evals.watch ? "watch" : "failing";
}

// — Helpers ——————————————————————————————————————————————————————————————————

/** The rows of the providers, the clients and the facts, with each agent key read through the merges. */
interface MergedSystems {
  providers: SystemsRows["providers"];
  providerCalls: SystemsRows["providerCalls"];
  clients: SystemsRows["clients"];
  repos: Map<string, string>;
  evals: Map<string, EvalCorrectness>;
  costByAgent: Map<string, number>;
  costByProvider: Map<string, number>;
}

function mergedSystems(rows: TopologyRows): MergedSystems {
  const merges = rows.merges ?? new Map<string, string>();
  const target = (key: string) => merges.get(key) ?? key;
  const providerCalls = new Map<string, SystemsRows["providerCalls"][number]>();
  for (const row of rows.systems?.providerCalls ?? []) {
    const agent = row.agent === null ? null : target(row.agent);
    const id = `${agent ?? ""}\u0000${row.provider}`;
    const found = providerCalls.get(id);
    if (found) {
      found.calls += row.calls;
      found.errors += row.errors;
      if (row.costUsd !== null) found.costUsd = (found.costUsd ?? 0) + row.costUsd;
    } else providerCalls.set(id, { ...row, agent });
  }
  const facts = rows.facts;
  const firstByTarget = <T>(source: ReadonlyMap<string, T> | undefined) => {
    const out = new Map<string, T>();
    // A merge target keeps its own value; else the first of its sources.
    for (const [key, value] of source ?? []) if (target(key) === key) out.set(key, value);
    for (const [key, value] of source ?? []) if (!out.has(target(key))) out.set(target(key), value);
    return out;
  };
  const costByAgent = new Map<string, number>();
  for (const call of providerCalls.values())
    if (call.agent !== null && call.costUsd !== null)
      costByAgent.set(call.agent, (costByAgent.get(call.agent) ?? 0) + call.costUsd);
  return {
    providers: rows.systems?.providers ?? [],
    providerCalls: [...providerCalls.values()],
    clients: rows.systems?.clients ?? [],
    repos: firstByTarget(facts?.repos),
    evals: firstByTarget(facts?.evals),
    costByAgent,
    costByProvider: new Map(facts?.costByProvider ?? []),
  };
}

function agentNodes(rows: TopologyRows, systems: MergedSystems): TopologyNode[] {
  const nodes = new Map<string, TopologyNode>();
  const add = (
    key: string,
    name: string,
    count: number,
    errorRate: number,
    extra: { workflow?: boolean; p95Ms?: number } = {},
  ) => {
    if (rows.hidden.has(key) || nodes.has(key)) return;
    nodes.set(
      key,
      node(extra.workflow ? "workflow" : "agent", key, name, count, errorRate, {
        repo: systems.repos.get(key) ?? null,
        costUsd: systems.costByAgent.get(key) ?? null,
        p95Ms: extra.p95Ms ?? null,
        evals: systems.evals.get(key) ?? null,
      }),
    );
  };
  for (const agent of rows.agents)
    add(agent.key, agent.displayName, agent.calls, agent.errorRate, agent);
  // An agent seen only at the end of an edge has no run of its own in the list.
  for (const edge of rows.handoffs) {
    add(edge.from, edge.fromName, 0, 0);
    add(edge.to, edge.toName, 0, 0);
  }
  for (const call of rows.calls)
    if (call.agent !== null) add(call.agent, rows.names.get(call.agent) ?? call.agent, 0, 0);
  for (const call of systems.providerCalls)
    if (call.agent !== null) add(call.agent, rows.names.get(call.agent) ?? call.agent, 0, 0);
  return [...nodes.values()];
}

/**
 * The two roles count the same calls from two processes, so the busier one stands for the server.
 * Where each recorded calls that the other did not, its edges add up to more than either.
 */
function serverNodes(rows: TopologyRows): TopologyNode[] {
  const inbound = new Map<string, number>();
  for (const { server, calls } of rows.calls)
    inbound.set(server, (inbound.get(server) ?? 0) + calls);
  const nodes = new Map<string, TopologyNode>();
  for (const row of [...rows.servers].sort((a, b) => b.calls - a.calls))
    if (!nodes.has(row.key))
      nodes.set(
        row.key,
        node(
          "mcp",
          row.key,
          row.displayName,
          Math.max(row.calls, inbound.get(row.key) ?? 0),
          row.errorRate,
          { p95Ms: row.p95Ms ?? null },
        ),
      );
  return [...nodes.values()];
}

function providerNodes(systems: MergedSystems): TopologyNode[] {
  return systems.providers.map((row) =>
    node(
      "llm",
      row.provider,
      providerName(row.provider),
      row.calls,
      rateOf(row.errors, row.calls),
      {
        costUsd: systems.costByProvider.get(row.provider) ?? null,
        p95Ms: row.p95Ms,
      },
    ),
  );
}

function clientNodes(systems: MergedSystems): TopologyNode[] {
  const totals = new Map<string, { calls: number; errors: number }>();
  for (const row of systems.clients) {
    const found = totals.get(row.client) ?? { calls: 0, errors: 0 };
    totals.set(row.client, { calls: found.calls + row.calls, errors: found.errors + row.errors });
  }
  return [...totals].map(([client, { calls, errors }]) =>
    node("client", client, client, calls, rateOf(errors, calls)),
  );
}

/** Where the calls with no agent come from: MCP calls and model calls. */
function projectNode(
  calls: readonly AgentMcpCalls[],
  providerCalls: MergedSystems["providerCalls"],
): TopologyNode | null {
  const own = [...calls, ...providerCalls].filter((call) => call.agent === null);
  if (own.length === 0) return null;
  const count = own.reduce((sum, call) => sum + call.calls, 0);
  const errors = own.reduce((sum, call) => sum + call.errors, 0);
  return node("project", "", "This project", count, rateOf(errors, count));
}

function edgesOf(rows: TopologyRows, systems: MergedSystems): TopologyEdge[] {
  const caller = (agent: string | null) => (agent === null ? PROJECT_NODE_ID : agentId(agent));
  const edges: TopologyEdge[] = [
    ...rows.handoffs.map((edge) => ({
      kind: "handoff" as const,
      from: agentId(edge.from),
      to: agentId(edge.to),
      count: edge.count,
      errors: null,
    })),
    ...rows.calls.map((call) => ({
      kind: "call" as const,
      from: caller(call.agent),
      to: nodeId("mcp", call.server),
      count: call.calls,
      errors: call.errors,
    })),
    ...systems.providerCalls.map((call) => ({
      kind: "llm" as const,
      from: caller(call.agent),
      to: nodeId("llm", call.provider),
      count: call.calls,
      errors: call.errors,
    })),
    ...systems.clients.map((call) => ({
      kind: "client" as const,
      from: nodeId("client", call.client),
      to: nodeId("mcp", call.server),
      count: call.calls,
      errors: call.errors,
    })),
  ];
  return edges.sort(
    (a, b) => b.count - a.count || a.from.localeCompare(b.from) || a.to.localeCompare(b.to),
  );
}

function node(
  kind: TopologyNodeKind,
  key: string,
  name: string,
  count: number,
  errorRate: number,
  facts: Partial<Pick<TopologyNode, "repo" | "costUsd" | "p95Ms" | "evals">> = {},
): TopologyNode {
  const p95Ms = facts.p95Ms ?? null;
  const evals = facts.evals ?? null;
  return {
    id: nodeId(kind, key),
    kind,
    key,
    name,
    count,
    errorRate,
    failing: errorRate > AGENT_ERROR_PILL_RATE,
    unhealthy:
      count > 0 && [errorTone(errorRate), p95Tone(p95Ms), evalTone(evals)].includes("failing"),
    repo: facts.repo ?? null,
    costUsd: facts.costUsd ?? null,
    p95Ms,
    evals,
  };
}

/** An agent and a workflow share the agent keys, so they share the ids: the links stay. */
function agentId(key: string): string {
  return `agent:${key}`;
}

function nodeId(kind: TopologyNodeKind, key: string): string {
  if (kind === "project") return PROJECT_NODE_ID;
  return kind === "workflow" ? agentId(key) : `${kind}:${key}`;
}

/** `anthropic` reads as `Anthropic`; a provider id with a dot or a dash keeps its case. */
function providerName(provider: string): string {
  const known: Record<string, string> = {
    anthropic: "Anthropic",
    openai: "OpenAI",
    "gcp.gemini": "Gemini",
    "gcp.vertex_ai": "Vertex AI",
    "aws.bedrock": "Bedrock",
    "azure.ai.openai": "Azure OpenAI",
    mistral_ai: "Mistral",
    groq: "Groq",
    deepseek: "DeepSeek",
    cohere: "Cohere",
    ollama: "Ollama",
  };
  return known[provider] ?? provider;
}

function busiestFirst(nodes: readonly TopologyNode[]): TopologyNode[] {
  return [...nodes].sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
}
