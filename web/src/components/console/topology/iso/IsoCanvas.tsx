"use client";

import { cn } from "@ratel/design-system/cn";
import { Kbd } from "@ratel/design-system/kbd";
import { usePrefersReducedMotion } from "@ratel/design-system/use-prefers-reduced-motion";
import {
  CalendarDays,
  ChevronDown,
  ChevronUp,
  CircleCheck,
  Clock,
  Ellipsis,
  Minus,
  Plus,
  Scan,
  Search,
  TriangleAlert,
  Unlink,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { formatInteger } from "@/lib/synthesis/traces/v2/format";
import {
  type CardSide,
  type ChipKind,
  type ChipTone,
  cardFacts,
  dotCounts,
  type IsoPlate,
  type IsoScene,
  type IsoTile,
  type IsoView,
  type IsoWorld,
  isoScene,
  isoWorld,
  matchTiles,
  type SceneCard,
} from "@/lib/views/project-entities/iso-layout";
import { nameWidth, type Point } from "@/lib/views/project-entities/map-drawing";
import type { Topology } from "@/lib/views/project-entities/topology";
import { nodeText } from "../topology-text";
import { KINDS, LEGEND_KINDS } from "./iso-kinds";
import { useFlowDots } from "./use-flow-dots";

/** A system that the hover, the focus or the search leaves out. */
const FADED = 0.2;
const ZOOM = { min: 0.25, max: 2.5, step: 1.25 } as const;
/** The first frame zooms out no further than this: the cards stay readable, the rest is a pan away. */
const FIRST_FRAME_MIN_ZOOM = 0.65;
/** A frame shorter than this opens with the legend folded. */
const LEGEND_OPEN_HEIGHT = 520;
/** The room the controls take at the top and the margin at the sides, kept free by "fit". */
const FRAME = { top: 64, side: 56 } as const;

const PULSE_STYLES = `
@keyframes iso-pulse { 0% { transform: scale(1); opacity: .7; } 100% { transform: scale(1.45); opacity: 0; } }
[data-iso-map] .iso-pulse { transform-box: fill-box; transform-origin: center; animation: iso-pulse 1.6s ease-out infinite; }
@media (prefers-reduced-motion: reduce) { [data-iso-map] .iso-pulse { animation: none; display: none; } }
`;

interface Camera {
  k: number;
  x: number;
  y: number;
}

/**
 * The isometric map: plates, tiles, flows and cards, with find, zoom, pan and a 2D view. The
 * whole map fades in once it is framed; under reduced motion nothing moves.
 */
export function IsoCanvas({
  graph,
  hrefs,
  initialView = "iso",
}: {
  graph: Topology;
  /** Each node's page, by node id; null where there is none. */
  hrefs: Record<string, string | null>;
  /** The view it opens in: tilted, or from above (2D). */
  initialView?: IsoView;
}) {
  const router = useRouter();
  const reduced = usePrefersReducedMotion();
  const world = useMemo(() => isoWorld(graph), [graph]);
  const [view, setView] = useState<IsoView>(initialView);
  const scene = useMemo(() => isoScene(world, view), [world, view]);
  const dots = useMemo(() => dotCounts(world.edges.map((edge) => edge.count)), [world]);
  const [focus, setFocus] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [camera, setCamera] = useState<Camera | null>(null);
  const [moving, setMoving] = useState(false);
  const [mounted, setMounted] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const legend = useRef<HTMLDivElement>(null);
  const flows = useRef<SVGGElement>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const motion = mounted && !reduced;
  useFlowDots(flows, scene.edges, { drawn: motion, active: motion && !moving });

  const [legendOpen, setLegendOpen] = useState(true);
  const frameMap = useCallback(
    (floor: number) => {
      const box = frame.current?.getBoundingClientRect();
      const below = (legend.current?.offsetHeight ?? 0) + 32;
      if (box) setCamera(framed(scene.bounds, box.width, box.height, below, floor));
    },
    [scene.bounds],
  );
  const fit = useCallback(() => frameMap(ZOOM.min), [frameMap]);
  useEffect(() => {
    setMounted(true);
    const height = frame.current?.getBoundingClientRect().height ?? 0;
    if (height < LEGEND_OPEN_HEIGHT) setLegendOpen(false);
  }, []);
  // After the legend settles, so that its height is left free.
  useEffect(() => {
    if (mounted) frameMap(FIRST_FRAME_MIN_ZOOM);
  }, [mounted, frameMap]);
  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    // Pinch on a trackpad, or the wheel with Ctrl or ⌘, zooms at the pointer; a plain wheel scrolls the page.
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const box = el.getBoundingClientRect();
      zoomAt(Math.exp(-event.deltaY * 0.01), event.clientX - box.left, event.clientY - box.top);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  });
  useEffect(() => {
    const slash = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      event.preventDefault();
      search.current?.focus();
    };
    document.addEventListener("keydown", slash);
    return () => document.removeEventListener("keydown", slash);
  }, []);

  const zoomAt = (factor: number, x: number, y: number) =>
    setCamera((now) => {
      if (!now) return now;
      const k = Math.min(ZOOM.max, Math.max(ZOOM.min, now.k * factor));
      return { k, x: x - ((x - now.x) * k) / now.k, y: y - ((y - now.y) * k) / now.k };
    });
  const zoomBy = (factor: number) => {
    const box = frame.current?.getBoundingClientRect();
    if (box) zoomAt(factor, box.width / 2, box.height / 2);
  };
  const lookAt = (id: string) => {
    const tile = scene.tiles.find((each) => each.id === id);
    const box = frame.current?.getBoundingClientRect();
    if (!tile || !box || !camera) return;
    setCamera({
      ...camera,
      x: box.width / 2 - (tile.center.x - scene.bounds.x) * camera.k,
      y: box.height / 2 - (tile.center.y - scene.bounds.y) * camera.k,
    });
  };

  const matches = useMemo(() => matchTiles(world, query), [world, query]);
  const lit = litSet(world, query.trim() ? matches : null, focus);
  const nodeOf = (target: EventTarget) =>
    (target as Element).closest?.("[data-iso-node]")?.getAttribute("data-iso-node") ?? null;

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || nodeOf(event.target) || !camera) return;
    if ((event.target as Element).closest("[data-iso-control]")) return;
    drag.current = {
      id: event.pointerId,
      x: event.clientX - camera.x,
      y: event.clientY - camera.y,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    setMoving(true);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const from = drag.current;
    if (!from || from.id !== event.pointerId) return;
    setCamera((now) => now && { ...now, x: event.clientX - from.x, y: event.clientY - from.y });
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    setMoving(false);
  };

  const tiles = new Map(world.tiles.map((tile) => [tile.id, tile]));
  const plates = new Map(world.plates.map((plate) => [plate.id, plate]));
  const origin = { x: scene.bounds.x, y: scene.bounds.y };
  const painted = [...scene.tiles].sort(
    (a, b) => a.box.y + a.box.height - (b.box.y + b.box.height),
  );

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: dragging pans the map; the buttons and the keyboard do the same.
    <div
      ref={frame}
      className={cn(
        "relative min-h-[22rem] flex-1 touch-none lg:min-h-0 select-none overflow-hidden bg-app",
        moving ? "cursor-grabbing" : "cursor-grab",
      )}
      style={{
        backgroundImage: "radial-gradient(circle, var(--color-line-strong) 1px, transparent 1.2px)",
        backgroundSize: "24px 24px",
      }}
      data-iso-map={view}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      // The camera moves the map: a scroll of the frame (a focused card the browser shows) would stay.
      onScroll={(event) => {
        event.currentTarget.scrollTop = 0;
        event.currentTarget.scrollLeft = 0;
      }}
    >
      <style>{PULSE_STYLES}</style>
      <div
        className={cn(
          "absolute top-0 left-0 origin-top-left transition-opacity duration-400 ease-out motion-reduce:transition-none",
          camera ? "opacity-100" : "opacity-0",
        )}
        style={{
          width: scene.bounds.width,
          height: scene.bounds.height,
          transform: camera
            ? `translate(${camera.x}px, ${camera.y}px) scale(${camera.k})`
            : undefined,
        }}
        onPointerOver={(event) => setFocus(nodeOf(event.target))}
        onPointerLeave={() => setFocus(null)}
      >
        <svg
          aria-hidden
          viewBox={`${scene.bounds.x} ${scene.bounds.y} ${scene.bounds.width} ${scene.bounds.height}`}
          width={scene.bounds.width}
          height={scene.bounds.height}
          className="absolute inset-0 overflow-visible"
        >
          <Plates scene={scene} plates={world.plates} />
          <g ref={flows}>
            {world.edges.map((edge, index) => {
              const line = scene.edges[index]!;
              const on = lit === null || (lit.has(edge.from) && lit.has(edge.to));
              const red = edge.unhealthy;
              return (
                <g
                  key={`${edge.from}|${edge.to}`}
                  opacity={on ? 1 : FADED}
                  data-iso-edge={edge.kind}
                  className="transition-opacity duration-150 motion-reduce:transition-none"
                >
                  <path
                    d={line.d}
                    fill="none"
                    stroke="var(--color-app)"
                    strokeWidth={edge.width + 4}
                    strokeLinecap="round"
                    opacity={0.9}
                  />
                  <path
                    d={line.d}
                    fill="none"
                    stroke={red ? "var(--color-danger-fill)" : "var(--color-fg-faint)"}
                    strokeOpacity={red ? 0.55 : 0.45}
                    strokeWidth={edge.width}
                    strokeLinecap="round"
                  />
                  {motion
                    ? Array.from({ length: dots[index] ?? 0 }, (_, slot) => (
                        <circle
                          // biome-ignore lint/suspicious/noArrayIndexKey: a dot has no identity but its slot.
                          key={slot}
                          data-dot={`${index}:${slot}:${dots[index]}`}
                          r={2.4 + Math.min(edge.width, 10) * 0.25}
                          cx={line.samples[0]?.x}
                          cy={line.samples[0]?.y}
                          opacity={0}
                          fill={red ? "var(--color-danger-fill)" : "var(--color-info)"}
                          stroke="var(--color-raised)"
                          strokeWidth={1.2}
                        />
                      ))
                    : null}
                  <Pill at={line.mid} text={formatInteger(edge.count)} red={red} />
                </g>
              );
            })}
          </g>
          {painted.map((tile) => {
            const world = tiles.get(tile.id)!;
            const href = hrefs[tile.id] ?? null;
            return (
              // biome-ignore lint/a11y/noStaticElementInteractions: the card next to the tile is its link and its focus.
              <g
                key={tile.id}
                data-iso-node={tile.id}
                opacity={lit === null || lit.has(tile.id) ? 1 : FADED}
                className={cn(
                  "transition-opacity duration-150 motion-reduce:transition-none",
                  href ? "cursor-pointer" : "cursor-default",
                )}
                onClick={href ? () => router.push(href) : undefined}
              >
                <Tile tile={tile} node={world} motion={motion} />
              </g>
            );
          })}
        </svg>
        {world.plates.map((plate, index) => (
          <PlateChip key={plate.id} plate={plate} at={scene.plates[index]!.chip} origin={origin} />
        ))}
        {scene.cards.map((card) => {
          const tile = tiles.get(card.id)!;
          return (
            <Card
              key={card.id}
              card={card}
              tile={tile}
              origin={origin}
              href={hrefs[card.id] ?? null}
              faded={lit !== null && !lit.has(card.id)}
              onFocus={() => {
                setFocus(card.id);
                // From the keyboard, a card off the frame comes into view.
                if (frame.current?.querySelector(":focus-visible")) lookAt(card.id);
              }}
              onBlur={() => setFocus(null)}
              plate={plates.get(tile.plate)}
            />
          );
        })}
      </div>

      <div data-iso-control className="absolute top-4 left-4 flex flex-wrap items-center gap-2">
        <label className="flex h-9 w-72 items-center gap-2 rounded-lg border border-line-strong bg-raised pr-1.5 pl-3 shadow-control focus-within:ring-2 focus-within:ring-focus">
          <Search aria-hidden className="size-4 shrink-0 text-fg-faint" />
          <input
            ref={search}
            type="search"
            value={query}
            placeholder="Find in diagram…"
            aria-label="Find in diagram"
            className="min-w-0 flex-1 bg-transparent text-sm text-fg outline-none placeholder:text-fg-faint"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setQuery("");
                event.currentTarget.blur();
              }
              if (event.key === "Enter" && matches[0]) lookAt(matches[0]);
            }}
          />
          {query.trim() ? (
            <span className="shrink-0 text-xs text-fg-subtle tabular-nums" aria-live="polite">
              {matches.length === 1 ? "1 match" : `${matches.length} matches`}
            </span>
          ) : (
            <Kbd className="shrink-0">/</Kbd>
          )}
        </label>
        <span className="flex h-9 items-center gap-1.5 rounded-lg border border-line-strong bg-raised px-3 text-sm font-medium text-fg-muted shadow-control">
          <CalendarDays aria-hidden className="size-4 text-fg-subtle" />
          Last 30 days
        </span>
      </div>

      <div
        data-iso-control
        className="absolute top-4 right-4 flex w-10 flex-col overflow-hidden rounded-lg border border-line-strong bg-raised shadow-control"
      >
        <Control label="Zoom in" onClick={() => zoomBy(ZOOM.step)}>
          <Plus className="size-4" />
        </Control>
        <Control label="Zoom out" onClick={() => zoomBy(1 / ZOOM.step)}>
          <Minus className="size-4" />
        </Control>
        <Control label="Fit the map" onClick={fit}>
          <Scan className="size-4" />
        </Control>
        <Control
          label={view === "iso" ? "Show in 2D" : "Show in 3D"}
          pressed={view === "flat"}
          onClick={() => setView(view === "iso" ? "flat" : "iso")}
        >
          <span className="text-xs font-semibold">2D</span>
        </Control>
      </div>

      <Legend ref={legend} open={legendOpen} onToggle={() => setLegendOpen(!legendOpen)} />
    </div>
  );
}

/** The camera that shows the whole map in a frame of `width` × `height`, the controls left free. */
function framed(
  bounds: IsoScene["bounds"],
  width: number,
  height: number,
  below: number,
  floor: number,
): Camera {
  const room = {
    width: Math.max(1, width - 2 * FRAME.side),
    height: Math.max(1, height - FRAME.top - below),
  };
  const k = Math.min(
    1.1,
    Math.max(floor, Math.min(room.width / bounds.width, room.height / bounds.height)),
  );
  return {
    k,
    x: FRAME.side + (room.width - bounds.width * k) / 2,
    y: FRAME.top + (room.height - bounds.height * k) / 2,
  };
}

/** What stays clear: the search's matches and their lines, or the focus and its neighbours. */
function litSet(world: IsoWorld, matches: readonly string[] | null, focus: string | null) {
  if (matches) {
    const out = new Set(matches);
    for (const edge of world.edges)
      if (out.has(edge.from) || out.has(edge.to)) {
        out.add(edge.from);
        out.add(edge.to);
      }
    return matches.length ? out : new Set<string>();
  }
  if (focus === null) return null;
  const out = new Set([focus]);
  for (const edge of world.edges) {
    if (edge.from === focus) out.add(edge.to);
    if (edge.to === focus) out.add(edge.from);
  }
  return out;
}

function Plates({ scene, plates }: { scene: IsoScene; plates: readonly IsoPlate[] }) {
  return (
    <g data-iso-plates="">
      {scene.plates.map((plate, index) => {
        const repo = plates[index]?.kind === "repo";
        const tint = repo ? "var(--color-violet)" : "var(--color-fg-faint)";
        return (
          <g key={plate.id} data-iso-plate={plates[index]?.kind}>
            {plate.sides.map((side, at) => (
              <polygon
                // biome-ignore lint/suspicious/noArrayIndexKey: a plate has two sides, always in this order.
                key={at}
                points={points(side)}
                fill={tint}
                fillOpacity={at === 0 ? 0.28 : 0.18}
              />
            ))}
            <polygon
              points={points(plate.top)}
              fill={tint}
              fillOpacity={repo ? 0.07 : 0.05}
              stroke={tint}
              strokeOpacity={repo ? 0.85 : 0.5}
              strokeWidth={1.4}
              strokeLinejoin="round"
            />
            <polygon
              points={points(plate.inset)}
              fill="none"
              stroke={tint}
              strokeOpacity={0.4}
              strokeWidth={1}
            />
          </g>
        );
      })}
    </g>
  );
}

function Tile({
  tile,
  node,
  motion,
}: {
  tile: IsoScene["tiles"][number];
  node: IsoTile;
  motion: boolean;
}) {
  const bad = node.node?.unhealthy ?? false;
  const Icon = node.node ? KINDS[node.node.kind].icon : Ellipsis;
  const [left, right] = tile.sides;
  const stroke = bad ? "var(--color-danger)" : "var(--color-line-active)";
  return (
    <>
      <ellipse
        cx={tile.ring.cx + 4}
        cy={tile.ring.cy + 3}
        rx={tile.ring.rx * 0.8}
        ry={tile.ring.ry * 0.8}
        fill="var(--color-fg)"
        fillOpacity={0.06}
      />
      {bad ? (
        <>
          <ellipse
            {...tile.ring}
            fill="var(--color-danger-fill)"
            fillOpacity={0.1}
            stroke="var(--color-danger-fill)"
            strokeWidth={2}
            data-iso-ring=""
          />
          {motion ? (
            <ellipse
              {...tile.ring}
              fill="none"
              stroke="var(--color-danger-fill)"
              strokeWidth={2}
              className="iso-pulse"
            />
          ) : null}
        </>
      ) : null}
      {left ? (
        <polygon
          points={points(left)}
          fill={bad ? "var(--color-danger-fill)" : "var(--color-hover)"}
          fillOpacity={bad ? 0.35 : 1}
          stroke={stroke}
          strokeLinejoin="round"
        />
      ) : null}
      {right ? (
        <polygon
          points={points(right)}
          fill={bad ? "var(--color-danger-fill)" : "var(--color-line-strong)"}
          fillOpacity={bad ? 0.5 : 1}
          stroke={stroke}
          strokeLinejoin="round"
        />
      ) : null}
      <polygon
        points={points(tile.top)}
        fill={bad ? "var(--color-danger-subtle)" : "var(--color-raised)"}
        stroke={stroke}
        strokeWidth={bad ? 1.3 : 1}
        strokeLinejoin="round"
      />
      <g transform={tile.icon}>
        <Icon
          width={24}
          height={24}
          strokeWidth={1.8}
          color={bad ? "var(--color-danger)" : "var(--color-fg-muted)"}
        />
      </g>
    </>
  );
}

function Pill({ at, text, red }: { at: Point; text: string; red: boolean }) {
  const width = nameWidth(text) * 0.9 + 14;
  return (
    <g data-iso-count="">
      <rect
        x={at.x - width / 2}
        y={at.y - 9}
        width={width}
        height={18}
        rx={9}
        fill="var(--color-raised)"
        stroke={red ? "var(--color-danger)" : "var(--color-line-strong)"}
        strokeOpacity={red ? 0.5 : 1}
      />
      <text
        x={at.x}
        y={at.y + 4}
        textAnchor="middle"
        className={cn("text-xs font-medium tabular-nums", red ? "fill-danger" : "fill-fg-muted")}
      >
        {text}
      </text>
    </g>
  );
}

function PlateChip({ plate, at, origin }: { plate: IsoPlate; at: Point; origin: Point }) {
  const sub =
    plate.kind === "clients"
      ? `${formatInteger(plate.systems)} ${plate.systems === 1 ? "client" : "clients"}`
      : `${formatInteger(plate.systems)} ${plate.systems === 1 ? "system" : "systems"}`;
  return (
    <div
      className="pointer-events-none absolute flex -translate-x-1/2 flex-col items-center gap-1 whitespace-nowrap"
      style={{ left: at.x - origin.x, top: at.y - origin.y + 14 }}
      data-iso-plate-chip={plate.kind}
    >
      {plate.kind === "repo" ? (
        <span className="flex items-center gap-1.5 rounded bg-fg px-2 py-0.5 text-sm text-app shadow-control">
          <GithubMark />
          repo:<b className="font-semibold">{plate.repo}</b>
        </span>
      ) : (
        <span className="flex items-center gap-1.5 rounded border border-dashed border-line-active bg-raised px-2 py-0.5 text-sm font-semibold text-fg-subtle">
          {plate.kind === "clients" ? (
            <KindIcon kind="client" className="size-3.5" />
          ) : (
            <Unlink aria-hidden className="size-3.5" />
          )}
          {plate.kind === "clients" ? "External MCP clients" : "Unlinked"}
        </span>
      )}
      <span className="rounded border border-line bg-raised px-1.5 text-xs font-medium text-fg">
        {sub}
      </span>
    </div>
  );
}

const ARROW: Record<CardSide, string> = {
  right: "top-1/2 -left-[5px] -translate-y-1/2 border-b border-l",
  left: "top-1/2 -right-[5px] -translate-y-1/2 border-t border-r",
  above: "-bottom-[5px] left-1/2 -translate-x-1/2 border-r border-b",
  below: "-top-[5px] left-1/2 -translate-x-1/2 border-t border-l",
};

function Card({
  card,
  tile,
  origin,
  href,
  faded,
  onFocus,
  onBlur,
  plate,
}: {
  card: SceneCard;
  tile: IsoTile;
  origin: Point;
  href: string | null;
  faded: boolean;
  onFocus: () => void;
  onBlur: () => void;
  plate: IsoPlate | undefined;
}) {
  const node = tile.node;
  const bad = node?.unhealthy ?? false;
  const label = node
    ? nodeText(node)
    : `${formatInteger(tile.more?.count ?? 0)} more systems on ${plate?.repo ?? "this plate"}: ${tile.more?.names.join(", ")}`;
  const className = cn(
    "absolute block rounded-lg border px-2 py-1.5 text-left shadow-control outline-none transition-opacity duration-150 focus-visible:ring-2 focus-visible:ring-focus motion-reduce:transition-none",
    bad ? "border-danger bg-danger-subtle" : "border-line-strong bg-raised",
    href ? "cursor-pointer hover:border-line-active" : "cursor-default",
    faded ? "opacity-20" : "opacity-100",
  );
  const style = {
    left: card.x - origin.x,
    top: card.y - origin.y,
    width: card.width,
    height: card.height,
  };
  const body = (
    <>
      <span
        aria-hidden
        className={cn(
          "absolute size-[9px] rotate-45",
          bad ? "border-danger bg-danger-subtle" : "border-line-strong bg-raised",
          ARROW[card.side],
        )}
      />
      {node ? <Face node={node} bad={bad} /> : <MoreFace tile={tile} />}
    </>
  );
  const shared = {
    style,
    className,
    "data-iso-node": card.id,
    "data-iso-card": node?.kind ?? "more",
    onFocus,
    onBlur,
    title: node ? node.name : tile.more?.names.join(", "),
  };
  if (href)
    return (
      <Link href={href} aria-label={`Open ${node?.name ?? ""}`} {...shared}>
        {body}
      </Link>
    );
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a card with no page still shows its whole name from the keyboard.
    <div tabIndex={0} role="img" aria-label={label} {...shared}>
      {body}
    </div>
  );
}

function Face({ node, bad }: { node: NonNullable<IsoTile["node"]>; bad: boolean }) {
  const facts = cardFacts(node);
  return (
    <>
      <span className="flex min-w-0 items-center gap-1.5 whitespace-nowrap">
        <KindIcon
          kind={node.kind}
          className={cn("size-3.5 shrink-0", bad ? "text-danger" : "text-fg-muted")}
        />
        <span className="min-w-0 truncate text-sm font-semibold text-fg">{node.name}</span>
        <span className="shrink-0 text-xs text-fg-subtle tabular-nums">{facts.volume}</span>
      </span>
      {facts.chips.length ? (
        <span className="mt-1 flex gap-1 overflow-hidden whitespace-nowrap">
          {facts.chips.map((chip) => (
            <Chip key={chip.kind} kind={chip.kind} tone={chip.tone}>
              {chip.text}
            </Chip>
          ))}
        </span>
      ) : null}
    </>
  );
}

function MoreFace({ tile }: { tile: IsoTile }) {
  return (
    <span className="flex items-center gap-1.5 whitespace-nowrap">
      <Ellipsis aria-hidden className="size-3.5 text-fg-muted" />
      <span className="text-sm font-semibold text-fg">
        +{formatInteger(tile.more?.count ?? 0)} more
      </span>
      <span className="text-xs text-fg-subtle">systems</span>
    </span>
  );
}

const CHIP_ICONS: Partial<Record<ChipKind, typeof Clock>> = {
  failures: TriangleAlert,
  p95: Clock,
  evals: CircleCheck,
};

const TONES: Record<ChipTone, string> = {
  ok: "bg-success-subtle text-success",
  watch: "bg-warning-subtle text-warning",
  failing: "bg-danger-subtle text-danger",
  plain: "bg-hover text-fg-subtle",
  none: "bg-hover text-fg-faint",
};

function Chip({ kind, tone, children }: { kind: ChipKind; tone: ChipTone; children: ReactNode }) {
  const Icon = CHIP_ICONS[kind];
  const empty = tone === "none";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-0.5 rounded px-1 text-xs font-medium tabular-nums",
        empty && kind === "evals"
          ? "border border-dashed border-line-active font-normal text-fg-faint"
          : TONES[tone],
      )}
      data-iso-chip={kind}
      data-tone={tone}
    >
      {Icon && !empty ? <Icon aria-hidden className="size-3" /> : null}
      {children}
    </span>
  );
}

function KindIcon({ kind, className }: { kind: keyof typeof KINDS; className?: string }) {
  const Icon = KINDS[kind].icon;
  return <Icon aria-hidden className={className} />;
}

function Control({
  label,
  pressed,
  onClick,
  children,
}: {
  label: string;
  pressed?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "grid h-10 place-items-center border-b border-line text-fg-muted outline-none last:border-b-0 hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset",
        pressed ? "bg-fg text-app hover:bg-fg" : "",
      )}
    >
      {children}
    </button>
  );
}

/** The kinds of systems, what a card says, and what a line's width means. */
function Legend({
  ref,
  open,
  onToggle,
}: {
  ref: RefObject<HTMLDivElement | null>;
  open: boolean;
  onToggle: () => void;
}) {
  const toggle = (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className="flex items-center gap-1 rounded-sm text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
    >
      {open ? (
        <ChevronDown aria-hidden className="size-3.5" />
      ) : (
        <ChevronUp aria-hidden className="size-3.5" />
      )}
      Legend
    </button>
  );
  if (!open)
    return (
      <div
        ref={ref}
        data-iso-control
        className="absolute bottom-4 left-4 rounded-lg border border-line-strong bg-raised px-3 py-1.5 text-sm shadow-overlay"
        data-iso-legend="folded"
      >
        {toggle}
      </div>
    );
  return (
    <div
      ref={ref}
      data-iso-control
      className="absolute bottom-4 left-4 flex max-w-[calc(100%-2rem)] flex-col gap-2 rounded-lg border border-line-strong bg-raised px-4 py-2.5 text-sm text-fg-muted shadow-overlay"
      data-iso-legend=""
    >
      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1">
        {toggle}
        <b className="w-16 font-semibold text-fg">Systems</b>
        {LEGEND_KINDS.map((kind) => (
          <span key={kind} className="flex items-center gap-1.5">
            <KindIcon kind={kind} className="size-3.5 text-fg-muted" />
            {KINDS[kind].label}
          </span>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <b className="w-16 font-semibold text-fg">Card</b>
        <Chip kind="failures" tone="plain">
          failures
        </Chip>
        <Chip kind="cost" tone="plain">
          $ cost / 30d
        </Chip>
        <Chip kind="p95" tone="plain">
          p95 time
        </Chip>
        <Chip kind="evals" tone="plain">
          evals: % correct · cases
        </Chip>
        <span aria-hidden className="mx-1 h-5 w-px bg-line" />
        <Chip kind="cost" tone="ok">
          healthy
        </Chip>
        <Chip kind="cost" tone="watch">
          watch
        </Chip>
        <Chip kind="cost" tone="failing">
          failing
        </Chip>
        <span aria-hidden className="mx-1 h-5 w-px bg-line" />
        <svg aria-hidden width={40} height={12} className="shrink-0">
          <path d="M2 7h10" stroke="var(--color-fg-faint)" strokeOpacity={0.6} strokeWidth={2} />
          <path d="M16 6h20" stroke="var(--color-fg-faint)" strokeOpacity={0.6} strokeWidth={7} />
        </svg>
        <span>line width = volume</span>
      </div>
    </div>
  );
}

/** The GitHub mark, as lucide drew it before it dropped brand icons. */
function GithubMark() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3.5"
    >
      <path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4" />
      <path d="M9 18c-4.51 2-5-2-5-4" />
    </svg>
  );
}

function points(list: readonly Point[]): string {
  return list.map((point) => `${point.x},${point.y}`).join(" ");
}
