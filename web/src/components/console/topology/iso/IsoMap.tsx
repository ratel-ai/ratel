import Link from "next/link";
import type { EmptyWindow } from "@/components/console/home/focused/WidgetEmpty";
import { TopologyEmpty } from "@/components/console/topology/TopologyEmpty";
import { agentHref, agentsHref } from "@/lib/views/agents/paths";
import { mcpServerHref, mcpServersHref } from "@/lib/views/mcp-servers/paths";
import { CLIENTS_PLATE, systemsMap } from "@/lib/views/project-entities/iso/model";
import type { Topology, TopologyNode } from "@/lib/views/project-entities/topology";
import { nodeText, plural } from "../topology-text";
import { type CardLink, IsoCanvas } from "./IsoCanvas";

/**
 * The isometric map of a project's systems (behind `isometricMap`): a plate per GitHub repository
 * with a block per agent, what they call in front of it, and the lines between them. The facts of
 * a system are in its card. A list says all of it to a screen reader.
 */
export function IsoMap({
  projectId,
  graph,
  range,
  linked,
  empty,
}: {
  projectId: string;
  graph: Topology;
  /** The window the links keep, such as `30d`. */
  range: string;
  /** The nodes link to the Agents and MCP servers pages. */
  linked: boolean;
  /** What an empty map says. */
  empty: EmptyWindow;
}) {
  if (graph.nodes.length === 0)
    return (
      <div className="flex min-h-0 flex-1 flex-col" data-topology="empty">
        <TopologyEmpty {...empty} />
      </div>
    );
  const names = new Map(graph.nodes.map((node) => [node.id, node.name]));
  const has = (kind: TopologyNode["kind"]) => graph.nodes.some((node) => node.kind === kind);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-topology="isometric">
      <IsoCanvas
        graph={graph}
        links={linked ? cardLinks(projectId, graph, range) : {}}
        mapId={projectId}
      />
      <ul className="sr-only" aria-label="Systems and their flows">
        {graph.nodes.map((node) => (
          <li key={node.id}>{nodeText(node)}</li>
        ))}
        {graph.edges.map((edge) => (
          <li key={`${edge.from}|${edge.to}`}>
            {edgeText(edge, names.get(edge.from) ?? edge.from, names.get(edge.to) ?? edge.to)}
          </li>
        ))}
      </ul>
      <footer className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 text-xs text-fg-subtle">
        <p className="min-w-0 flex-1 basis-64">
          {/* A narrow widget has no room for it, and a phone has no wheel. */}
          <span className="@max-md:hidden">
            One plate per GitHub repository. Point at a system to see its path; drag to move, Ctrl
            or ⌘ and the wheel to zoom.{" "}
          </span>
          {omittedText(graph.omitted)}
        </p>
        {linked && has("agent") ? (
          <SeeAll href={agentsHref(projectId, { range })}>See all agents</SeeAll>
        ) : null}
        {linked && has("mcp") ? (
          <SeeAll href={mcpServersHref(projectId, { range })}>See all MCP servers</SeeAll>
        ) : null}
      </footer>
    </div>
  );
}

/**
 * Agents and workflows open the agent's page, MCP servers the server's, and "+N more" the list of
 * them. The others open none.
 */
export function cardLinks(
  projectId: string,
  graph: Topology,
  range: string,
): Record<string, CardLink> {
  const agents = { href: agentsHref(projectId, { range }), label: "See all agents" };
  const servers = { href: mcpServersHref(projectId, { range }), label: "See all MCP servers" };
  const linkOf = ({ kind, key }: Pick<TopologyNode, "kind" | "key">): CardLink | null => {
    if (kind === "agent" || kind === "workflow")
      return { href: agentHref(projectId, key, { range }), label: "Open agent" };
    if (kind === "mcp")
      return { href: mcpServerHref(projectId, key, { range }), label: "Open server" };
    return null;
  };
  const links = Object.fromEntries(
    graph.nodes.flatMap((node) => {
      const link = linkOf(node);
      return link ? [[node.id, link]] : [];
    }),
  );
  for (const { id, folded, plate } of systemsMap(graph).systems)
    if (folded && plate !== CLIENTS_PLATE)
      links[id] = folded.every((node) => node.kind === "mcp") ? servers : agents;
  return links;
}

function SeeAll({ href, children }: { href: string; children: string }) {
  return (
    <Link
      href={href}
      className="shrink-0 rounded-sm text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
    >
      {children}
    </Link>
  );
}

function edgeText(edge: Topology["edges"][number], from: string, to: string): string {
  if (edge.kind === "handoff")
    return `${from} hands work to ${to}: ${plural(edge.count, "handoff")}`;
  return `${from} calls ${to}: ${plural(edge.count, "call")}, ${plural(edge.errors ?? 0, "error")}`;
}

function omittedText({ agents, servers, providers, clients, atLeast }: Topology["omitted"]) {
  const parts = [
    agents > 0 ? plural(agents, "agent") : null,
    servers > 0 ? plural(servers, "MCP server") : null,
    providers > 0 ? plural(providers, "LLM provider") : null,
    clients > 0 ? plural(clients, "MCP client") : null,
  ].filter((part) => part !== null);
  if (parts.length === 0) return null;
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0];
  return `Not drawn: ${atLeast ? "at least " : ""}${list} with less traffic.`;
}
