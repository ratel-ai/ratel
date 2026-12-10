"use client";

import { cn } from "@ratel/design-system/cn";
import { Bot, Box, type LucideIcon, Server } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { formatInteger } from "@/lib/synthesis/traces/v2/format";
import type { TopologyNodeKind } from "@/lib/views/project-entities/topology";
import {
  type EdgeView,
  edgeView,
  type PlacedEdge,
  type PlacedNode,
  TOPOLOGY_LINE_CHARS,
  TOPOLOGY_TEXT,
  type TopologyLayout,
} from "@/lib/views/project-entities/topology-layout";
import { countText, cut, edgeText, errorText, nodeText } from "./topology-text";

const ICONS: Record<TopologyNodeKind, LucideIcon> = { agent: Bot, mcp: Server, project: Box };
/** A bold name is wider than the count line under it. */
const NAME_LENGTH = TOPOLOGY_LINE_CHARS - 3;
/** A box that a hovered box does not touch. */
const FADED_NODE = 0.35;

/**
 * The map's drawing. With nothing hovered it shows the handoffs and the calls that fail the
 * most; a pointer on a box (or focus on it) brings that box's edges forward with their counts.
 */
export function TopologyCanvas({
  layout,
  hrefs,
  bare,
}: {
  layout: TopologyLayout;
  /** Each node's page, by node id; null where there is none. */
  hrefs: Record<string, string | null>;
  bare: boolean;
}) {
  const [focus, setFocus] = useState<string | null>(null);
  const views = layout.edges.map((edge) => edgeView(edge, focus));
  const near = focus === null ? null : neighbours(layout.edges, focus);
  const hover = (id: string | null) => () => setFocus(id);
  return (
    // biome-ignore lint/a11y/useSemanticElements: an SVG has no fieldset; it groups the linked boxes.
    <svg
      role="group"
      aria-label="Agents and MCP servers"
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      width={layout.width}
      height={layout.height}
      className={cn("block shrink-0", bare ? "m-auto" : "mx-auto")}
      data-topology-focus={focus ?? undefined}
      // One listener for every box: the box under the pointer, or none over the edges and the gaps.
      onPointerOver={(event) =>
        setFocus(
          (event.target as Element).closest("[data-node-id]")?.getAttribute("data-node-id") ?? null,
        )
      }
      onPointerLeave={hover(null)}
    >
      <defs>
        <Arrow id="topology-arrow" color="var(--color-fg-subtle)" />
        <Arrow id="topology-arrow-failing" color="var(--color-danger)" />
      </defs>
      {layout.edges.map((edge, index) => (
        <Edge key={`${edge.from}|${edge.to}`} edge={edge} view={views[index]} />
      ))}
      {layout.edges.map((edge, index) =>
        views[index].label ? (
          <text
            key={`${edge.from}|${edge.to}`}
            aria-hidden
            x={edge.label.x}
            y={edge.label.y + 4}
            textAnchor="middle"
            className={cn(
              "text-xs tabular-nums [paint-order:stroke]",
              views[index].tone === "danger" ? "fill-danger" : "fill-fg-muted",
              bare ? "stroke-app" : "stroke-raised",
            )}
            strokeWidth={4}
            data-topology-label
          >
            {formatInteger(edge.count)}
          </text>
        ) : null,
      )}
      {layout.nodes.map((node) => (
        <Node
          key={node.id}
          node={node}
          href={hrefs[node.id] ?? null}
          faded={near !== null && !near.has(node.id)}
          onEnter={hover(node.id)}
          onLeave={hover(null)}
        />
      ))}
    </svg>
  );
}

/** The node and the nodes an edge ties it to. */
function neighbours(edges: readonly PlacedEdge[], id: string): Set<string> {
  const out = new Set([id]);
  for (const edge of edges) {
    if (edge.from === id) out.add(edge.to);
    if (edge.to === id) out.add(edge.from);
  }
  return out;
}

function Arrow({ id, color }: { id: string; color: string }) {
  return (
    <marker
      id={id}
      viewBox="0 0 8 8"
      refX="7"
      refY="4"
      markerUnits="userSpaceOnUse"
      markerWidth="9"
      markerHeight="9"
      orient="auto-start-reverse"
    >
      <path d="M0,0 L8,4 L0,8 z" fill={color} />
    </marker>
  );
}

function Edge({ edge, view }: { edge: PlacedEdge; view: EdgeView }) {
  const danger = view.tone === "danger";
  return (
    <path
      d={edge.path}
      fill="none"
      stroke={danger ? "var(--color-danger)" : "var(--color-fg-subtle)"}
      strokeOpacity={view.opacity}
      strokeWidth={view.width}
      markerEnd={danger ? "url(#topology-arrow-failing)" : "url(#topology-arrow)"}
      className="transition-[stroke-opacity] duration-150 motion-reduce:transition-none"
      data-topology-edge={edge.kind}
      data-emphasis={edge.emphasis}
    >
      <title>{edgeText(edge)}</title>
    </path>
  );
}

function Node({
  node,
  href,
  faded,
  onEnter,
  onLeave,
}: {
  node: PlacedNode;
  href: string | null;
  faded: boolean;
  onEnter: () => void;
  onLeave: () => void;
}) {
  const Icon = ICONS[node.kind];
  const box = (
    <g
      data-topology-node={node.kind}
      data-node-id={node.id}
      opacity={faded ? FADED_NODE : 1}
      className="transition-opacity duration-150 motion-reduce:transition-none"
    >
      <title>{nodeText(node)}</title>
      <rect
        x={node.x}
        y={node.y}
        width={node.width}
        height={node.height}
        rx={6}
        fill={node.failing ? "var(--color-danger-subtle)" : "var(--color-app)"}
        stroke={node.failing ? "var(--color-danger)" : "var(--color-line-strong)"}
      />
      <Icon
        aria-hidden
        x={node.x + 11}
        y={node.y + 16}
        width={16}
        height={16}
        strokeWidth={1.5}
        className={node.failing ? "text-danger" : "text-fg-muted"}
      />
      <text
        x={node.x + TOPOLOGY_TEXT.inset}
        y={node.y + 21}
        className="fill-fg text-xs font-semibold"
      >
        {cut(node.name, NAME_LENGTH)}
      </text>
      <text
        x={node.x + TOPOLOGY_TEXT.inset}
        y={node.y + 37}
        className={`text-xs tabular-nums ${node.failing ? "fill-danger" : "fill-fg-subtle"}`}
      >
        {cut(
          node.failing ? `${countText(node)}, ${errorText(node)}` : countText(node),
          TOPOLOGY_LINE_CHARS,
        )}
      </text>
    </g>
  );
  if (!href) return box;
  return (
    <Link
      href={href}
      aria-label={`Open ${node.name}`}
      onFocus={onEnter}
      onBlur={onLeave}
      className="outline-none hover:[&_rect]:stroke-line-active focus-visible:[&_rect]:stroke-focus focus-visible:[&_rect]:stroke-2"
    >
      {box}
    </Link>
  );
}
