"use client";

import { useRouter } from "next/navigation";
import type { CSSProperties } from "react";
import { formatInteger } from "@/lib/synthesis/traces/v2/format";
import {
  type HandoffMapLayout,
  MAP_LINE,
  type MapNode,
  type MapPoint,
} from "@/lib/views/project-entities/agents-model";

/** The card around the drawing: its padding and its borders, in px. */
const FRAME = 26;
/** How round an arrow turns, in px. */
const TURN = 10;

/**
 * The handoff map (the approved RP-25 design): who hands work to whom, left to right. A box's
 * width is its runs, an edge's width its handoffs, a red box an agent past 10% errors. A click on
 * a box opens the agent. The page leaves it out when no agent hands work off. It is as wide as
 * its drawing, 22rem at least; a map wider than the page scrolls in its card, never shrunk.
 */
export function AgentHandoffMap({
  layout,
  hrefs,
}: {
  layout: HandoffMapLayout;
  hrefs: Record<string, string>;
}) {
  const router = useRouter();
  return (
    <section
      aria-labelledby="handoff-map-title"
      className="flex min-w-0 flex-col rounded-lg border border-line bg-raised lg:grow lg:basis-(--map-width)"
      style={{ "--map-width": `max(22rem, ${layout.width + FRAME}px)` } as CSSProperties}
    >
      <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
        <h2 id="handoff-map-title" className="text-sm font-semibold text-fg">
          Handoff map
        </h2>
        <span className="flex items-center gap-3 text-xs text-fg-subtle">
          <span className="inline-flex items-center gap-1">
            <span aria-hidden className="size-1.5 rounded-full bg-success" />
            healthy
          </span>
          <span className="inline-flex items-center gap-1">
            <span aria-hidden className="size-1.5 rounded-full bg-danger" />
            &gt;10% errors
          </span>
        </span>
      </header>
      <div className="overflow-x-auto px-3 py-10">
        <svg
          role="img"
          aria-label="Handoffs between agents"
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          width={layout.width}
          height={layout.height}
          className="mx-auto block max-w-none"
        >
          <defs>
            <marker
              id="handoff-arrow"
              viewBox="0 0 8 8"
              refX="7"
              refY="4"
              markerUnits="userSpaceOnUse"
              markerWidth="9"
              markerHeight="9"
              orient="auto-start-reverse"
            >
              <path d="M0,0 L8,4 L0,8 z" fill="var(--color-fg-subtle)" />
            </marker>
          </defs>
          {layout.edges.map((edge) => (
            <g key={`${edge.from}|${edge.to}`}>
              <path
                d={roundedPath(edge.points)}
                fill="none"
                stroke="var(--color-fg-subtle)"
                strokeOpacity={0.7}
                strokeWidth={edge.width}
                markerEnd="url(#handoff-arrow)"
              />
              <text
                x={edge.label.x + edge.label.width / 2}
                y={edge.label.y + edge.label.height - 1}
                textAnchor="middle"
                className="fill-fg-subtle text-[10px] tabular-nums"
              >
                {formatInteger(edge.count)}
              </text>
            </g>
          ))}
          {layout.nodes.map((node) => (
            <MapBox
              key={node.key}
              node={node}
              onOpen={() => {
                const href = hrefs[node.key];
                if (href) router.push(href);
              }}
            />
          ))}
        </svg>
      </div>
      <p className="border-t border-line px-4 py-3 text-xs text-fg-subtle">
        Left to right: who hands work to whom. A wider box has more runs, a wider arrow more
        handoffs. Click an agent to open it.
      </p>
    </section>
  );
}

function MapBox({ node, onOpen }: { node: MapNode; onOpen: () => void }) {
  const center = node.x + node.width / 2;
  // The name's lines, then the runs, in the middle of the box.
  const firstLine = node.y + (node.height - node.lines.length * MAP_LINE) / 2 + 4;
  return (
    // biome-ignore lint/a11y/useSemanticElements: an SVG group has no button element; it takes the role.
    <g
      role="button"
      tabIndex={0}
      aria-label={`Open ${node.name}`}
      className="cursor-pointer outline-none focus-visible:[&>rect]:stroke-focus"
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen();
        }
      }}
    >
      <title>{node.name}</title>
      <rect
        x={node.x}
        y={node.y}
        width={node.width}
        height={node.height}
        rx={6}
        fill={node.failing ? "var(--color-danger-subtle)" : "var(--color-app)"}
        stroke={node.failing ? "var(--color-danger)" : "var(--color-line-strong)"}
        strokeWidth={1}
      />
      <text textAnchor="middle" className="fill-fg text-[11px] font-semibold">
        {node.lines.map((line, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a line of a name has no other identity.
          <tspan key={index} x={center} y={firstLine + index * MAP_LINE}>
            {line}
          </tspan>
        ))}
      </text>
      <text
        x={center}
        y={firstLine + node.lines.length * MAP_LINE}
        textAnchor="middle"
        className={`font-mono text-[9px] tabular-nums ${node.failing ? "fill-danger" : "fill-fg-subtle"}`}
      >
        {formatInteger(node.runs)} runs
      </text>
    </g>
  );
}

/** The segments as one line with round turns. */
function roundedPath(points: readonly MapPoint[]): string {
  const [start, ...rest] = points;
  let d = `M${start.x},${start.y}`;
  rest.forEach((corner, index) => {
    const next = rest[index + 1];
    if (!next) {
      d += ` L${corner.x},${corner.y}`;
      return;
    }
    const before = toward(corner, points[index]);
    const after = toward(corner, next);
    d += ` L${before.x},${before.y} Q${corner.x},${corner.y} ${after.x},${after.y}`;
  });
  return d;
}

/** The point where a turn at `corner` starts, on the way to `other`: at most half of it. */
function toward(corner: MapPoint, other: MapPoint): MapPoint {
  const length = Math.hypot(other.x - corner.x, other.y - corner.y);
  if (length === 0) return corner;
  const share = Math.min(TURN, length / 2) / length;
  return {
    x: corner.x + (other.x - corner.x) * share,
    y: corner.y + (other.y - corner.y) * share,
  };
}
