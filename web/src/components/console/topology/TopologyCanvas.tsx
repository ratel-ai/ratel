"use client";

import { cn } from "@ratel/design-system/cn";
import { Bot, Box, type LucideIcon, Server } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { formatInteger } from "@/lib/synthesis/traces/v2/format";
import { roundedPath } from "@/lib/views/project-entities/map-drawing";
import type { TopologyNodeKind } from "@/lib/views/project-entities/topology";
import {
  type EdgeView,
  edgeView,
  type Box as MapBox,
  type PlacedEdge,
  type PlacedNode,
  TOPOLOGY_LINE_CHARS,
  TOPOLOGY_TEXT,
  type TopologyLayout,
  wholeBox,
} from "@/lib/views/project-entities/topology-layout";
import { countText, cut, edgeText, errorText, nodeText } from "./topology-text";

const ICONS: Partial<Record<TopologyNodeKind, LucideIcon>> = {
  agent: Bot,
  mcp: Server,
  project: Box,
};
/** A box that a hovered box does not touch. */
const FADED_NODE = 0.35;
const FOCUS_RING =
  "outline-none focus-visible:[&_rect]:stroke-focus focus-visible:[&_rect]:stroke-2";
/** From the top of a 12px line to its baseline. */
const COUNT_BASELINE = 12;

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
  const map = useRef<SVGSVGElement>(null);
  const [first] = layout.nodes;
  const opensAt = first ? first.y + first.height / 2 : 0;
  // A card smaller than its map opens at the first box: the corner over it can be empty.
  useEffect(() => {
    const card = map.current?.parentElement;
    if (card) card.scrollTop = opensAt - card.clientHeight / 2;
  }, [opensAt]);
  const drawn = layout.edges.map((edge) => ({ edge, view: edgeView(edge, focus) }));
  const focused = layout.nodes.find((node) => node.id === focus);
  const whole = focused?.shortened ? wholeBox(focused) : null;
  const near = focus === null ? null : neighbours(layout.edges, focus);
  const hover = (id: string | null) => () => setFocus(id);
  return (
    // biome-ignore lint/a11y/useSemanticElements: an SVG has no fieldset; it groups the linked boxes.
    <svg
      ref={map}
      role="group"
      aria-label="Agents and MCP servers"
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      width={layout.width}
      height={layout.height}
      className={cn("group block shrink-0 overflow-visible", bare ? "m-auto" : "mx-auto")}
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
      {layersOf(drawn).map(([opacity, edges]) => (
        <g key={opacity} opacity={opacity}>
          {edges.map(({ edge, view }) => (
            <Edge key={`${edge.from}|${edge.to}`} edge={edge} view={view} />
          ))}
        </g>
      ))}
      {drawn.map(({ edge, view }) =>
        view.label ? (
          <text
            key={`${edge.from}|${edge.to}`}
            aria-hidden
            x={view.label.x + view.label.width / 2}
            y={view.label.y + COUNT_BASELINE}
            textAnchor="middle"
            className={cn(
              "text-xs tabular-nums",
              view.tone === "danger" ? "fill-danger" : "fill-fg-muted",
            )}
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
      {whole ? (
        // The box under the pointer or the focus, grown to its whole name, over the others.
        <g
          aria-hidden
          className="pointer-events-none [&>rect]:stroke-line-active group-has-focus-visible:[&>rect]:stroke-focus group-has-focus-visible:[&>rect]:stroke-2"
          data-topology-whole
        >
          {/* A failing box is tinted glass: this hides what is under it. */}
          <rect {...boxOf(whole)} rx={6} className="fill-app" />
          <Face node={whole} />
        </g>
      ) : null}
    </svg>
  );
}

/**
 * The edges by how visible they are, the faintest first. A layer fades as one, so the calls that
 * share a line are not darker where they meet.
 */
function layersOf<T extends { view: EdgeView }>(drawn: readonly T[]): [number, T[]][] {
  const layers = new Map<number, T[]>();
  for (const each of drawn)
    layers.set(each.view.opacity, [...(layers.get(each.view.opacity) ?? []), each]);
  return [...layers].sort(([a], [b]) => a - b);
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
      d={roundedPath(edge.points)}
      fill="none"
      stroke={danger ? "var(--color-danger)" : "var(--color-fg-subtle)"}
      strokeWidth={view.width}
      markerEnd={danger ? "url(#topology-arrow-failing)" : "url(#topology-arrow)"}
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
  const box = (
    <g
      // A shortened name shows in full from the keyboard too, also where the box is no link.
      {...(node.shortened && !href
        ? {
            tabIndex: 0,
            role: "img",
            "aria-label": nodeText(node),
            onFocus: onEnter,
            onBlur: onLeave,
          }
        : {})}
      data-topology-node={node.kind}
      data-node-id={node.id}
      opacity={faded ? FADED_NODE : 1}
      className={cn("transition-opacity duration-150 motion-reduce:transition-none", FOCUS_RING)}
    >
      <title>{nodeText(node)}</title>
      <Face node={node} />
    </g>
  );
  if (!href) return box;
  return (
    <Link
      href={href}
      aria-label={`Open ${node.name}`}
      onFocus={onEnter}
      onBlur={onLeave}
      className={cn("hover:[&_rect]:stroke-line-active", FOCUS_RING)}
    >
      {box}
    </Link>
  );
}

/** What a box shows: its icon, its name and its count. */
function Face({ node }: { node: PlacedNode }) {
  const Icon = ICONS[node.kind] ?? Box;
  // The name's lines, then the count, in the middle of the box.
  const x = node.x + TOPOLOGY_TEXT.inset;
  const first = node.y + (node.height - (node.lines.length - 1) * TOPOLOGY_TEXT.line) / 2 - 3;
  return (
    <>
      <rect
        {...boxOf(node)}
        rx={6}
        fill={node.failing ? "var(--color-danger-subtle)" : "var(--color-app)"}
        stroke={node.failing ? "var(--color-danger)" : "var(--color-line-strong)"}
      />
      <Icon
        aria-hidden
        x={node.x + 11}
        y={node.y + node.height / 2 - 8}
        width={16}
        height={16}
        strokeWidth={1.5}
        className={node.failing ? "text-danger" : "text-fg-muted"}
      />
      <text className="fill-fg text-xs font-semibold">
        {node.lines.map((line, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a line of a name has no other identity.
          <tspan key={index} x={x} y={first + index * TOPOLOGY_TEXT.line}>
            {line}
          </tspan>
        ))}
      </text>
      <text
        x={x}
        y={first + node.lines.length * TOPOLOGY_TEXT.line}
        className={`text-xs tabular-nums ${node.failing ? "fill-danger" : "fill-fg-subtle"}`}
      >
        {cut(
          node.failing ? `${countText(node)}, ${errorText(node)}` : countText(node),
          TOPOLOGY_LINE_CHARS,
        )}
      </text>
    </>
  );
}

function boxOf({ x, y, width, height }: MapBox): MapBox {
  return { x, y, width, height };
}
