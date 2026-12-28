"use client";

import { cn } from "@ratel/design-system/cn";
import { usePrefersReducedMotion } from "@ratel/design-system/use-prefers-reduced-motion";
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { type MapSystem, systemsMap } from "@/lib/views/project-entities/iso/model";
import { planOf, readingOrder } from "@/lib/views/project-entities/iso/plan";
import {
  accessibleName,
  factsText,
  matchingSystems,
  valueText,
} from "@/lib/views/project-entities/iso/words";
import type { Topology } from "@/lib/views/project-entities/topology";
import { IsoControls } from "./IsoControls";
import { IsoDrawing } from "./IsoDrawing";
import { IsoLegend } from "./IsoLegend";
import { LineCard, SystemCard } from "./MapCards";
import { useMapEngine } from "./use-map-engine";
import { useMapLayout } from "./use-map-layout";
import { useMapPointer } from "./use-map-pointer";

/** The pointer rests this long on a system before its card appears, in ms. */
const CARD_WAIT = 180;

export interface CardLink {
  href: string;
  label: string;
}

/**
 * The client part of the isometric map: the drawing, the names as buttons, the card, and the
 * controls. React draws the elements and knows what the reader looks at; `map-engine.ts` moves
 * them, frame by frame.
 */
export function IsoCanvas({
  graph,
  links,
  mapId,
}: {
  graph: Topology;
  /** The page of a system, by its id. A system with no page is not in it. */
  links: Readonly<Record<string, CardLink>>;
  /** The same for each mount of one map, so its entrance plays one time. */
  mapId: string;
}) {
  const map = useMemo(() => systemsMap(graph), [graph]);
  const plan = useMemo(() => planOf(map), [map]);
  const order = useMemo(
    () => readingOrder(plan).flatMap((id) => map.system(id) ?? []),
    [plan, map],
  );
  const [focus, setFocus] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [flat, setFlat] = useState(false);
  const still = usePrefersReducedMotion();
  const root = useRef<HTMLDivElement>(null);
  const names = useRef<HTMLDivElement>(null);
  const gradients = useId();

  const matches = useMemo(() => matchingSystems({ systems: order }, query), [order, query]);
  const lit = useMemo(() => {
    if (focus !== null) return map.path(focus);
    if (query.trim()) return new Set(matches.flatMap(({ id }) => [...map.path(id)]));
    return picked === null ? null : map.path(picked);
  }, [map, focus, picked, query, matches]);

  const layout = useMapLayout({ root, names, map, plan });
  const card = useCardId(focus ?? picked, picked);
  const attention = { focus, picked, lit, card };
  const engine = useMapEngine({ root, names, layout, still, mapId, ...attention });
  useEffect(() => engine.current?.turnTo(flat ? 1 : 0), [engine, flat]);
  const { dragging, ...pointer } = useMapPointer({ root, engine, setFocus, setPicked });

  // On the document: a press on a block leaves the focus of the keyboard outside the map.
  useEffect(() => {
    if (card === null) return;
    const close = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      // In another part of the page, such as the chat of the agent, the key is not for the map. A
      // press on a block gives the focus to an element around the map.
      const at = document.activeElement;
      const map = root.current;
      if (at && map && !map.contains(at) && !at.contains(map)) return;
      event.preventDefault();
      const name = names.current?.querySelector<HTMLElement>(`[data-name="${CSS.escape(card)}"]`);
      if (name?.nextElementSibling?.contains(document.activeElement)) name.focus();
      setPicked(null);
      setFocus(null);
    };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [card]);

  // A new graph can leave out the system whose card is open.
  useEffect(() => {
    if (picked !== null && !map.system(picked)) setPicked(null);
  }, [map, picked]);

  const show = useCallback(
    (id: string) => {
      setQuery("");
      setPicked(id);
      engine.current?.goTo(id);
      // The next Tab stop is then the link in its card.
      names.current
        ?.querySelector<HTMLElement>(`[data-name="${CSS.escape(id)}"]`)
        ?.focus({ preventScroll: true });
    },
    [engine],
  );
  const line = card === null ? undefined : map.line(card);

  return (
    <div className="iso-frame relative flex flex-col lg:min-h-0 lg:flex-1">
      <div
        ref={root}
        {...pointer}
        className={cn(
          "iso-map relative h-[40rem] shrink-0 select-none overflow-clip bg-app lg:h-auto lg:min-h-0 lg:flex-1",
          dragging ? "cursor-grabbing" : focus ? "cursor-pointer" : "cursor-grab",
        )}
        style={{ touchAction: "pan-y" }}
        data-iso-map={flat ? "flat" : "iso"}
        data-ready={layout ? "" : undefined}
      >
        <svg aria-hidden className="iso-layer">
          <defs>
            <pattern
              id={`${gradients}-grid`}
              width={GRID.step}
              height={GRID.step}
              patternUnits="userSpaceOnUse"
            >
              <circle className="iso-grid" cx={GRID.step / 2} cy={GRID.step / 2} r={GRID.radius} />
            </pattern>
          </defs>
          <rect
            data-grid=""
            x={-GRID.far}
            y={-GRID.far}
            width={2 * GRID.far}
            height={2 * GRID.far}
            opacity={0}
            fill={`url(#${gradients}-grid)`}
          />
        </svg>
        <div className="iso-layer iso-fade" />
        <svg aria-hidden className="iso-layer" data-drawing="">
          {layout ? <IsoDrawing map={layout.map} parts={layout.side.parts} id={gradients} /> : null}
        </svg>
        <svg aria-hidden className="iso-layer iso-dots" data-dots="" />
        <div ref={names} className="iso-layer">
          {order.map((system) => (
            <Fragment key={system.id}>
              <Name
                system={system}
                open={picked === system.id}
                engine={engine}
                onFocus={setFocus}
              />
              {card === system.id ? (
                <SystemCard
                  system={system}
                  link={picked === system.id ? links[system.id] : undefined}
                  kept={picked === system.id}
                />
              ) : null}
            </Fragment>
          ))}
          {line ? (
            <LineCard
              line={line}
              from={map.system(line.from)?.name ?? ""}
              to={map.system(line.to)?.name ?? ""}
            />
          ) : null}
        </div>
        <div className="iso-layer iso-edge" />
        <IsoControls
          query={query}
          matches={matches.length}
          onQuery={setQuery}
          onFind={() => matches[0] && show(matches[0].id)}
          flat={flat}
          onZoom={(direction) => engine.current?.zoomStep(direction)}
          onFit={() => engine.current?.fit()}
          onTurn={() => setFlat(!flat)}
        />
      </div>
      <IsoLegend systems={map.systems} />
    </div>
  );
}

/** The grid of points on the floor: the distance between two, their radius, and how far it goes. */
const GRID = { step: 32, radius: 1, far: 9000 } as const;

/** The name of a system: a button that opens its card. */
function Name({
  system,
  open,
  engine,
  onFocus,
}: {
  system: MapSystem;
  open: boolean;
  engine: ReturnType<typeof useMapEngine>;
  onFocus: (id: string | null) => void;
}) {
  const facts = factsText(system);
  return (
    <button
      type="button"
      data-name={system.id}
      data-look={system.unhealthy ? "" : undefined}
      data-last={system.plate === null ? "" : undefined}
      aria-label={accessibleName(system)}
      aria-expanded={open}
      className="iso-name rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-app"
      onFocus={(event) => {
        // The keyboard does the same as the pointer. A name out of view comes into view.
        if (!event.currentTarget.matches(":focus-visible")) return;
        onFocus(system.id);
        engine.current?.goTo(system.id);
      }}
      onBlur={() => onFocus(null)}
    >
      <span>{system.name}</span>
      <span>{valueText(system)}</span>
      {facts ? <span>{facts}</span> : null}
    </button>
  );
}

/** Whose card shows: at once for the open one and next to an open card, else after a short rest. */
function useCardId(wanted: string | null, picked: string | null): string | null {
  const [shown, setShown] = useState<string | null>(null);
  const now = wanted !== null && (wanted === picked || shown !== null) ? wanted : null;
  useEffect(() => {
    if (wanted === null || now !== null) {
      setShown(now);
      return;
    }
    const timer = setTimeout(() => setShown(wanted), CARD_WAIT);
    return () => clearTimeout(timer);
  }, [wanted, now]);
  return now;
}
