import { cn } from "@ratel/design-system/cn";
import Link from "next/link";
import type { EmptyWindow } from "@/components/console/home/focused/WidgetEmpty";
import { TopologyCanvas } from "@/components/console/topology/TopologyCanvas";
import { TopologyEmpty } from "@/components/console/topology/TopologyEmpty";
import { agentHref, agentsHref } from "@/lib/views/agents/paths";
import { mcpServerHref, mcpServersHref } from "@/lib/views/mcp-servers/paths";
import type {
  Topology,
  TopologyNode,
  TopologyNodeKind,
} from "@/lib/views/project-entities/topology";
import { topologyLayout } from "@/lib/views/project-entities/topology-layout";
import { flatTopology } from "@/lib/views/project-entities/topology-view";
import { edgeText, nodeText, plural } from "./topology-text";

/**
 * The topology of a project: its agents by handoff depth, left to right, then
 * the MCP servers they call. The map scrolls inside its card where it does not
 * fit, and a list says the same to a screen reader.
 */
export function TopologyMap({
  projectId,
  range,
  linked,
  bare = false,
  empty,
  graph: whole,
}: {
  projectId: string;
  graph: Topology;
  /** The window the links keep, such as `7d`. */
  range: string;
  /** The nodes link to the Agents and MCP servers pages. */
  linked: boolean;
  /** A widget, without a frame: the map fills it and scrolls both ways. */
  bare?: boolean;
  /** What an empty map says. */
  empty: EmptyWindow;
}) {
  const graph = flatTopology(whole);
  const layout = topologyLayout(graph);
  const hrefOf = (node: TopologyNode) => (linked ? nodeHref(projectId, node, range) : null);
  const has = (kind: TopologyNodeKind) => graph.nodes.some((node) => node.kind === kind);
  if (graph.nodes.length === 0)
    return (
      <div
        className={bare ? "flex min-h-0 flex-1 flex-col" : "rounded-lg border border-line"}
        data-topology="empty"
      >
        <TopologyEmpty {...empty} />
      </div>
    );
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col",
        bare ? "min-h-0 flex-1" : "rounded-lg border border-line bg-raised",
      )}
      data-topology=""
    >
      <div
        className={cn(
          "flex flex-1",
          bare ? "min-h-0 overflow-auto px-3" : "items-center overflow-x-auto p-3",
        )}
      >
        <TopologyCanvas
          layout={layout}
          hrefs={Object.fromEntries(layout.nodes.map((node) => [node.id, hrefOf(node)]))}
          bare={bare}
        />
      </div>
      <ul className="sr-only" aria-label="Agents, MCP servers and their flows">
        {layout.nodes.map((node) => (
          <li key={node.id}>{nodeText(node)}</li>
        ))}
        {layout.edges.map((edge) => (
          <li key={`${edge.from}|${edge.to}`}>{edgeText(edge)}</li>
        ))}
      </ul>
      <footer
        className={cn(
          "flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 text-xs text-fg-subtle",
          bare ? "" : "border-t border-line",
        )}
      >
        <span className="min-w-0 flex-1 basis-64">{caption(graph)}</span>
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

function nodeHref(projectId: string, node: TopologyNode, range: string): string | null {
  if (node.kind === "agent") return agentHref(projectId, node.key, { range });
  if (node.kind === "mcp") return mcpServerHref(projectId, node.key, { range });
  return null;
}

function caption(graph: Topology): string {
  const named = graph.nodes.some((node) => node.kind === "agent");
  const lead = named
    ? "Left to right: who hands work to whom, then the MCP servers they call. Point at a box to see its calls. Red is past 10% errors."
    : "No span names an agent in this window (gen_ai.agent.name). Red is past 10% errors.";
  const more = omittedText(graph.omitted);
  return more ? `${lead} ${more}` : lead;
}

function omittedText({ agents, servers, atLeast }: Topology["omitted"]): string | null {
  const parts = [
    agents > 0 ? plural(agents, "agent") : null,
    servers > 0 ? plural(servers, "MCP server") : null,
  ].filter((part) => part !== null);
  if (parts.length === 0) return null;
  return `Not drawn: ${atLeast ? "at least " : ""}${parts.join(" and ")} with less traffic.`;
}
