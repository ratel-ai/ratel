"use client";

/**
 * PROTOTYPE: the `show` card. Each block draws only what the server resolved
 * (`_meta["sh.ratel/view"].blocks`, web/src/lib/mcp/show/blocks.ts); the
 * arguments arrive first (tool-input), so the skeleton already has each block's
 * height. The card never scrolls inside: the shell reports its height
 * (size-changed) and the host follows. The dashboard and the run open full
 * screen only on a click.
 *
 * PROTOTYPE (stage): `show({ stage: true })` draws a live card. It polls the app-only stage_get
 * while the document is visible, in any display mode, and morphs when stage_set moved its version:
 * inline in the chat, in the host's own expanded panel (Claude's ⤢, a tall frame that the host
 * still calls inline), and in MCP fullscreen where the host offers it (then on its own). A card
 * shown without stage becomes live when the person moves it to fullscreen ("Side panel"). The
 * stage's id reaches the model in the result's text; ui/update-model-context repeats it where the
 * host takes it.
 */
import { StatusDot } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { DotSpark } from "@ratel/design-system/dot-matrix";
import { type StatProps, StatRow } from "@ratel/design-system/stat-row";
import { Callout, EmptyState, Skeleton as Placeholder } from "@ratel/design-system/states";
import { ArrowUpRight, CircleSlash, Pin, PinOff } from "lucide-react";
import { type AnimationPlaybackControls, animate, type Transition } from "motion";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { CardActInput, CardActResult } from "@/components/console/agent/AgentCard";
import { NeedsYouCards } from "@/components/console/agent/NeedsYouCards";
import { WidgetBody } from "@/components/console/dashboards/WidgetBody";
import { ScoreLead } from "@/components/console/health/focused/FocusedScore";
import { EmptyScoreRing } from "@/components/console/health/v2/HealthScore";
import { KIND_DOT } from "@/components/console/traces/kind";
import { RunSummaryBody } from "@/components/console/traces/RunPanel";
import type { ShownBlock, ShownCards } from "@/lib/mcp/show/blocks";
import type { MetricUnit } from "@/lib/synthesis/metrics/catalog";
import { costLabel } from "@/lib/synthesis/traces/v2/cost-label";
import { formatDuration, formatInteger } from "@/lib/synthesis/traces/v2/format";
import { RUN_STATUS_LABEL, RUN_STATUS_TONE } from "@/lib/synthesis/traces/v2/runs";
import { formatMetric } from "@/lib/views/dashboards/chart-model";
import type { DashboardRange } from "@/lib/views/dashboards/links";
import type { DashboardFilters, WidgetInput, WidgetResult } from "@/lib/views/dashboards/types";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import { type Change, hasTrend, percentChange, pointChange } from "@/lib/views/home/overview-model";
import { type RatelView, useRatelView } from "../../shell/bridge";
import { mountView } from "../../shell/mount";
import type { ToolSuccess } from "../../shell/state";
import { ERROR_TITLES } from "../../shell/view-frame";
import { Dashboard } from "../dashboard/dashboard";
import view from "./bindings";
import { matchUnits, placesOf, type UnitId } from "./morph";

type Unit = MetricUnit | "text";

/** A figure as the console's stats and dashboards write it (formatMetric), so the card and the console agree. */
function fmt(value: number | null | undefined, unit: Unit): string {
  if (unit === "text") return String(value ?? "–");
  return formatMetric(value === undefined || Number.isNaN(value) ? null : value, unit);
}

// ------------------------------------------------------------------ motion

/** The person asked the system for less motion: values and blocks swap at once. */
function reducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true
  );
}

const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)";
/** PROTOTYPE (harness ?slow=N): every timing of a change N times longer, to look at its frames. */
const SLOW =
  typeof window === "undefined"
    ? 1
    : Math.max(1, Number((window as { __RATEL_SLOW?: number }).__RATEL_SLOW ?? 1) || 1);
/**
 * A change of a live card is read, not acted on: it arrives on its own, up to a poll after the
 * model's call, so it runs slower than a response to a click (~750 ms in all) and in an order the
 * eye can follow: what leaves goes first, what stays moves, what is new arrives as the moves land.
 *
 * One timing family for what stays: units move and resize, rows slide, lines and counts move and
 * the card's height follows on the same critically damped spring, so a newer version picks each of
 * them up with its speed.
 */
const MOVE: Transition = { type: "spring", visualDuration: 0.5 * SLOW, bounce: 0 };
/** A unit or a row that leaves is out of the layout at once and fades, long enough to see what went. */
const EXIT: Transition = { duration: 0.2 * SLOW, ease: [0.23, 1, 0.32, 1] };
const EXIT_MS = 200 * SLOW;
/**
 * A new unit or row arrives as the moves land (two states never crossfade in one place), under the
 * units that move: a moving unit carries the card's own background over it, so nothing shows
 * through while it passes.
 */
const ENTER_AT = 0.3 * SLOW;
/** In a crossfade the new units start as the old ones are half gone, so the card is never empty. */
const CROSS_AT = 0.04 * SLOW;
const ENTER: Transition = { duration: 0.38 * SLOW, ease: [0.23, 1, 0.32, 1] };
/** Each new unit, row or stat after the first waits a little longer, less each time (not a metronome). */
function stagger(at: number): number {
  return [0, 0.06, 0.11, 0.15, 0.18, 0.2][Math.min(at, 5)] * SLOW;
}
/** The wash on a changed unit, with reduced motion. */
const MARK_MS = 1200;
/** Text that changes: the new words start rising as the old ones are half gone. */
const SWAP_GAP_MS = 90 * SLOW;
const SWAP_IN_MS = 320 * SLOW;
/** The first composition: each unit rises in a little after the one before it. */
const INTRO: Transition = { duration: 0.42 * SLOW, ease: [0.23, 1, 0.32, 1] };

/** True inside a live card: its blocks morph between versions. */
const LiveCard = createContext(false);

/** How long a digit takes to roll to its new place. */
const ROLL_MS = 800 * SLOW;
/** Moves through the digits it passes instead of jumping most of the way in the first frames. */
const ROLL_EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
/** The units turn first, each place to their left a little later, as an odometer's wheels do. */
const ROLL_STEP_MS = 35 * SLOW;
const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

/** One digit as a column of 0–9 that slides to it; a new one rises in. */
function Digit({ digit, arrives, place }: { digit: number; arrives: boolean; place: number }) {
  return (
    <span
      className="relative inline-block"
      // Clipped to its line, with room for the face's tight spacing on the sides; the digits going by
      // fade at its edges instead of showing a sliver of the next one.
      style={{
        clipPath: "inset(0 -0.15em)",
        maskImage:
          "linear-gradient(to bottom, transparent, #000 0.2em, #000 calc(100% - 0.2em), transparent)",
        animation: arrives ? `ratel-place-in ${ROLL_MS * 0.6}ms ${EASE_OUT} both` : undefined,
      }}
    >
      <span className="invisible">0</span>
      <span
        className="absolute inset-x-0 top-0 flex flex-col items-center motion-reduce:transition-none"
        style={{
          transform: `translateY(${-digit * 10}%)`,
          transition: `transform ${ROLL_MS}ms ${ROLL_EASE} ${Math.min(place, 4) * ROLL_STEP_MS}ms`,
        }}
      >
        {DIGITS.map((d) => (
          <span key={d}>{d}</span>
        ))}
      </span>
    </span>
  );
}

/**
 * A figure whose digits roll to their new values in a live card, like an odometer: a digit that
 * stays in its place turns, a new place rises in, a place that goes leaves at once. `intro`: it
 * also rolls up from zeros when it appears (the figure a block leads with). Elsewhere, plain text.
 */
function Roll({
  value,
  unit,
  intro = false,
}: {
  value: number | null;
  unit: Unit;
  intro?: boolean;
}) {
  const live = useContext(LiveCard);
  const text = fmt(value, unit);
  const places = placesOf(text);
  const known = useRef<Set<string> | null>(null);
  const [zeros, setZeros] = useState(intro);
  useEffect(() => {
    if (!zeros) return;
    if (reducedMotion()) {
      setZeros(false);
      return;
    }
    // Drawn at zero first, so the digits have somewhere to roll from.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setZeros(false));
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  useLayoutEffect(() => {
    known.current = new Set(places.map((place) => place.key));
  });
  if (!live && !intro) return <>{text}</>;
  return (
    <span className="whitespace-nowrap">
      <span className="sr-only">{text}</span>
      <span aria-hidden className="select-none">
        {places.map(({ key, char }, at) => {
          const arrives = known.current !== null && !known.current.has(key);
          return /\d/.test(char) ? (
            <Digit
              key={key}
              digit={zeros ? 0 : Number(char)}
              arrives={arrives}
              place={places.slice(at + 1).filter((next) => /\d/.test(next.char)).length}
            />
          ) : (
            <span
              key={key}
              className="inline-block whitespace-pre"
              style={
                arrives
                  ? { animation: `ratel-place-in ${ROLL_MS * 0.6}ms ${EASE_OUT} both` }
                  : undefined
              }
            >
              {char}
            </span>
          );
        })}
      </span>
    </span>
  );
}

/**
 * Text that changes in a live card: the old words leave upward as the new ones rise into their
 * place, both blurred a little in between, so the eye reads one change and not a flicker. `live`
 * overrides the card's (the card's own title sits outside its blocks). `wrap`: several lines.
 */
function Swap({
  text,
  className,
  live: forced,
  wrap = false,
}: {
  text: string;
  className?: string;
  live?: boolean;
  wrap?: boolean;
}) {
  const inCard = useContext(LiveCard);
  const live = forced ?? inCard;
  const [old, setOld] = useState<{ text: string; at: number } | null>(null);
  const last = useRef(text);
  const turn = useRef(0);
  useLayoutEffect(() => {
    if (last.current === text) return;
    const was = last.current;
    last.current = text;
    if (!live || reducedMotion()) return;
    turn.current += 1;
    setOld({ text: was, at: turn.current });
    const timer = setTimeout(() => setOld(null), SWAP_IN_MS + SWAP_GAP_MS);
    return () => clearTimeout(timer);
  }, [text, live]);
  const fit = wrap ? undefined : "truncate";
  return (
    <span
      className={cn(
        wrap ? "grid" : "inline-grid max-w-full",
        "min-w-0 [&>*]:col-start-1 [&>*]:row-start-1",
        className,
      )}
    >
      {old ? (
        <span
          key={`old-${old.at}`}
          aria-hidden
          className={fit}
          style={{ animation: `ratel-swap-out ${EXIT_MS}ms ${EASE_OUT} both` }}
        >
          {old.text}
        </span>
      ) : null}
      <span
        key={turn.current}
        className={fit}
        style={
          old
            ? { animation: `ratel-swap-in ${SWAP_IN_MS}ms ${EASE_OUT} ${SWAP_GAP_MS}ms both` }
            : undefined
        }
      >
        {text}
      </span>
    </span>
  );
}

/**
 * Animates its own height when its content grows or shrinks, on the card's spring, so the frame
 * the host sizes from it follows the units instead of jumping. The content keeps its natural
 * height, which the card measures.
 */
function Morph({ children, active }: { children: ReactNode; active: boolean }) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = outer.current;
    const content = inner.current;
    if (!active || !box || !content) return;
    let last = content.offsetHeight;
    let running: AnimationPlaybackControls | null = null;
    const observer = new ResizeObserver(() => {
      const height = content.offsetHeight;
      if (Math.abs(height - last) < 2) return;
      // A change during an animation starts from where the box is now, not from the old height.
      const from = running ? box.getBoundingClientRect().height : last;
      running?.stop();
      running = null;
      last = height;
      if (reducedMotion()) {
        box.style.height = "";
        return;
      }
      // Clipped only while it shrinks: growing content is revealed by its own unit.
      box.style.overflow = height < from ? "clip" : "";
      const run = animate(box, { height: [`${from}px`, `${height}px`] }, MOVE);
      running = run;
      void run.then(() => {
        if (running !== run) return;
        running = null;
        box.style.height = "";
        box.style.overflow = "";
      });
    });
    observer.observe(content);
    return () => {
      observer.disconnect();
      running?.stop();
      box.style.height = "";
      box.style.overflow = "";
    };
  }, [active]);
  return (
    <div ref={outer}>
      <div ref={inner}>{children}</div>
    </div>
  );
}

// ------------------------------------------------------------------ blocks

/** A block's title, as a console card titles its widget (CardFrame). */
function BlockTitle({ children }: { children: string }) {
  return (
    <div className="mb-2 flex text-sm font-semibold text-fg">
      <Swap text={children} />
    </div>
  );
}

type NumberItem = Extract<ShownBlock, { kind: "number" }>["items"][number];

/** The change on the window before, as the Overview writes it: points for a share, else percent. */
function changeOf(item: NumberItem): Change | null {
  if (item.previous === undefined || item.previous === null || item.value === null) return null;
  return item.unit === "ratio"
    ? pointChange(item.value, item.previous)
    : percentChange(item.value, item.previous);
}

/** A key number as the Overview draws its stats: the figure, its change and a spark of its days. */
function statOf(item: NumberItem): StatProps {
  const change = changeOf(item);
  const label = item.label.charAt(0).toUpperCase() + item.label.slice(1).replace(/_/g, " ");
  const goodWhen = item.goodWhen ?? null;
  return {
    label,
    value: <Roll value={item.value} unit={item.unit} intro />,
    ...(item.trend && hasTrend(item.trend)
      ? { trend: <DotSpark values={item.trend} label={`${label} over time`} /> }
      : {}),
    ...(change
      ? {
          delta: {
            value: change.text,
            direction: change.direction,
            good:
              goodWhen === null || change.direction === "flat"
                ? null
                : change.direction === goodWhen,
            label: item.versus ?? "vs the previous window",
          },
        }
      : {}),
  };
}

/** A row's stats by their label (StatRow keys them the same way), and where each one is. */
function cellsOf(box: Element): Map<string, HTMLElement> {
  const cells = new Map<string, HTMLElement>();
  for (const cell of box.querySelectorAll<HTMLElement>("dl > div"))
    cells.set(cell.querySelector("dt")?.textContent ?? "", cell);
  return cells;
}

/**
 * The stats of a live card between two versions (StatRow draws them): a stat that stays keeps its
 * element, so its figure rolls, and slides to its new cell; a new one's label and figure rise in
 * once the rest has mostly moved (its figure rolling up from zeros); a copy of one that left fades
 * where it was. A newer version stops them where they are and starts from there.
 */
function useStatMotion(
  box: React.RefObject<HTMLDivElement | null>,
  signature: string,
  live: boolean,
) {
  const measured = useRef<string | null>(null);
  const shot = useRef<Map<
    string,
    { x: number; y: number; width: number; height: number; copy: HTMLElement }
  > | null>(null);
  const running = useRef<AnimationPlaybackControls[]>([]);
  const ghosts = useRef<HTMLElement[]>([]);
  if (live && box.current && measured.current !== null && measured.current !== signature) {
    const base = box.current.getBoundingClientRect();
    shot.current = new Map(
      [...cellsOf(box.current)].map(([label, cell]) => {
        const at = cell.getBoundingClientRect();
        const copy = cell.cloneNode(true) as HTMLElement;
        return [
          label,
          {
            x: at.left - base.left,
            y: at.top - base.top,
            width: at.width,
            height: at.height,
            copy,
          },
        ];
      }),
    );
  }
  useLayoutEffect(() => {
    const before = shot.current;
    shot.current = null;
    const first = measured.current === null;
    measured.current = signature;
    const root = box.current;
    if (first || !before || !root) return;
    for (const run of running.current) run.stop();
    running.current = [];
    for (const ghost of ghosts.current) ghost.remove();
    ghosts.current = [];
    if (reducedMotion()) return;
    const now = cellsOf(root);
    for (const cell of now.values()) cell.style.transform = "";
    const base = root.getBoundingClientRect();
    let fresh = 0;
    for (const [label, cell] of now) {
      const was = before.get(label);
      if (!was) {
        const delay = ENTER_AT + stagger(fresh++);
        // Its content, not the cell: the row's hairlines are its background, seen through the cell.
        for (const part of cell.children) {
          (part as HTMLElement).style.opacity = "0";
          running.current.push(animate(part, { opacity: [0, 1], y: [6, 0] }, { ...ENTER, delay }));
        }
        continue;
      }
      const at = cell.getBoundingClientRect();
      const dx = was.x - (at.left - base.left);
      const dy = was.y - (at.top - base.top);
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5)
        running.current.push(animate(cell, { x: [dx, 0], y: [dy, 0] }, MOVE));
    }
    for (const [label, was] of before) {
      if (now.has(label)) continue;
      const copy = was.copy;
      Object.assign(copy.style, {
        position: "absolute",
        left: `${was.x}px`,
        top: `${was.y}px`,
        width: `${was.width}px`,
        height: `${was.height}px`,
        margin: "0",
        pointerEvents: "none",
      });
      copy.setAttribute("aria-hidden", "true");
      copy.inert = true;
      root.appendChild(copy);
      ghosts.current.push(copy);
      const run = animate(copy, { opacity: [1, 0] }, EXIT);
      running.current.push(run);
      void run.then(() => copy.remove());
    }
  }, [signature, live]);
  useEffect(
    () => () => {
      for (const run of running.current) run.stop();
      for (const ghost of ghosts.current) ghost.remove();
    },
    [],
  );
}

/** The console's own key numbers (DESIGN.md, Numbers): one to four in a row. */
function Numbers({ items }: { items: NumberItem[] }) {
  const live = useContext(LiveCard);
  const box = useRef<HTMLDivElement>(null);
  useStatMotion(box, items.map((item) => item.label).join("\u0000"), live);
  const wide =
    ["", "", "@min-[420px]:grid-cols-2", "@min-[480px]:grid-cols-3", "@min-[560px]:grid-cols-4"][
      items.length
    ] ?? "";
  return (
    <div ref={box} className="relative">
      <StatRow
        stats={items.map(statOf)}
        // The Overview's row: no frame of its own, inside the card.
        className={cn(
          "rounded-none border-0",
          items.length === 1 && "grid-cols-1",
          wide,
          "@min-[420px]:[&>*:last-child:nth-child(odd)]:col-span-1",
        )}
      />
    </div>
  );
}

/** The console's own widget (WidgetBody, as a dashboard draws it), when the server sent one. */
function ConsoleBody({
  block,
  height,
}: {
  block: Extract<ShownBlock, { kind: "chart" | "table" }>;
  height?: number;
}) {
  const widget = block.console;
  if (!widget) return null;
  return (
    <div className="flex min-w-0 flex-col" style={height ? { height } : undefined}>
      <WidgetBody
        projectId={widget.projectId}
        widget={widget.widget as unknown as WidgetInput}
        result={widget.result as WidgetResult}
        range={widget.range as DashboardRange}
        filters={widget.filters as DashboardFilters}
        fill={height !== undefined}
        compact
      />
    </div>
  );
}

type TableBlock = Extract<ShownBlock, { kind: "table" }>;

/** A table's rows by their first cell (DataTable keys them the same way), and where each one is. */
function rowsOf(table: Element): Map<string, { row: HTMLTableRowElement; y: number }> {
  const base = table.getBoundingClientRect();
  const seen = new Map<string, number>();
  const rows = new Map<string, { row: HTMLTableRowElement; y: number }>();
  for (const row of table.querySelectorAll<HTMLTableRowElement>("tbody tr")) {
    const name = row.cells[0]?.textContent ?? "";
    const n = seen.get(name) ?? 0;
    seen.set(name, n + 1);
    rows.set(n ? `${name}#${n}` : name, { row, y: row.getBoundingClientRect().top - base.top });
  }
  return rows;
}

/** The table as it was on screen just before a new version, and a copy of it for the rows that leave. */
interface TableShot {
  rows: Map<string, number>;
  header: string;
  copy: HTMLTableElement;
  top: number;
  left: number;
}

/**
 * The rows of a live card's table between two versions (DataTable draws them, so motion's layout
 * cannot reach them): a row that stays slides from where it was, a new one fades in once the rest
 * has mostly moved, and a copy of the old table, with only the rows that left, fades out over it.
 * A newer version stops them where they are and starts from there.
 */
function useRowMotion(
  box: React.RefObject<HTMLDivElement | null>,
  signature: string,
  live: boolean,
) {
  const measured = useRef<string | null>(null);
  const shot = useRef<TableShot | null>(null);
  const running = useRef<AnimationPlaybackControls[]>([]);
  const ghost = useRef<HTMLElement | null>(null);
  const table = box.current?.querySelector("table");
  if (live && table && measured.current !== null && measured.current !== signature) {
    const base = box.current?.getBoundingClientRect();
    const at = table.getBoundingClientRect();
    shot.current = {
      rows: new Map([...rowsOf(table)].map(([name, { y }]) => [name, y])),
      header: table.tHead?.textContent ?? "",
      copy: table.cloneNode(true) as HTMLTableElement,
      top: at.top - (base?.top ?? 0),
      left: at.left - (base?.left ?? 0),
    };
  }
  useLayoutEffect(() => {
    const before = shot.current;
    shot.current = null;
    const first = measured.current === null;
    measured.current = signature;
    const shown = box.current?.querySelector("table");
    if (first || !before || !shown || !box.current) return;
    for (const run of running.current) run.stop();
    running.current = [];
    ghost.current?.remove();
    ghost.current = null;
    if (reducedMotion()) return;
    const rows = rowsOf(shown);
    for (const { row } of rows.values()) row.style.transform = "";
    const now = rowsOf(shown);
    let fresh = 0;
    for (const [name, { row, y }] of now) {
      const was = before.rows.get(name);
      if (was === undefined) {
        // Hidden until its turn: an animation's delay does not hold its first frame.
        row.style.opacity = "0";
        running.current.push(
          animate(row, { opacity: [0, 1] }, { ...ENTER, delay: ENTER_AT + stagger(fresh++) * 0.5 }),
        );
      } else if (Math.abs(was - y) > 0.5)
        running.current.push(animate(row, { y: [was - y, 0] }, MOVE));
    }
    const header = shown.tHead?.textContent ?? "";
    if (header !== before.header && shown.tHead) {
      shown.tHead.style.opacity = "0";
      running.current.push(
        animate(shown.tHead, { opacity: [0, 1] }, { ...ENTER, delay: ENTER_AT }),
      );
    }
    const gone = [...before.rows.keys()].some((name) => !now.has(name));
    if (!gone && header === before.header) return;
    // The copy keeps only what left: its rows that stay are hidden, as is a header that stays.
    const copy = before.copy;
    for (const [name, { row }] of rowsOf(copy)) if (now.has(name)) row.style.visibility = "hidden";
    if (header === before.header && copy.tHead) copy.tHead.style.visibility = "hidden";
    Object.assign(copy.style, {
      position: "absolute",
      top: `${before.top}px`,
      left: `${before.left}px`,
      width: `${shown.offsetWidth}px`,
      margin: "0",
      pointerEvents: "none",
      zIndex: "-1",
    });
    copy.setAttribute("aria-hidden", "true");
    copy.inert = true;
    box.current.appendChild(copy);
    ghost.current = copy;
    const run = animate(copy, { opacity: [1, 0] }, EXIT);
    running.current.push(run);
    void run.then(() => {
      copy.remove();
      if (ghost.current === copy) ghost.current = null;
    });
  }, [signature, live]);
  useEffect(
    () => () => {
      for (const run of running.current) run.stop();
      ghost.current?.remove();
    },
    [],
  );
}

/** A table block: the console's own table (WidgetBody), whose rows slide between versions of a live card. */
function Table({ block }: { block: TableBlock }) {
  const live = useContext(LiveCard);
  const box = useRef<HTMLDivElement>(null);
  const seen = new Map<string, number>();
  const keys = block.rows.map((cells, index) => {
    const name = String(cells[0] ?? index);
    const n = seen.get(name) ?? 0;
    seen.set(name, n + 1);
    return n ? `${name}#${n}` : name;
  });
  useRowMotion(
    box,
    `${block.columns.map((column) => column.name).join("|")}\u0000${keys.join("|")}`,
    live,
  );
  return (
    <div ref={box} className="relative isolate">
      <ConsoleBody block={block} />
    </div>
  );
}

type RunBlock = Extract<ShownBlock, { kind: "run" }>;
type RunStep = RunBlock["summary"]["steps"][number];

/** The console's colour for a step (components/console/traces/kind.ts): one per kind, danger when it failed. */
function stepClass(step: RunStep): string {
  return step.failed ? "bg-danger" : KIND_DOT[step.kind];
}

/** The run's steps on one line, each where it ran and as long as it took, on the track of the whole run. */
function Strip({ steps }: { steps: RunStep[] }) {
  const end = Math.max(1, ...steps.map((step) => step.offsetMs + step.durationMs));
  return (
    <div className="relative h-1.5 overflow-hidden rounded-[2px] bg-mark-track" aria-hidden>
      {steps.map((step, index) => (
        <span
          key={index}
          className={cn("absolute inset-y-0", stepClass(step))}
          style={{
            left: `${(step.offsetMs / end) * 100}%`,
            width: `max(2px, ${(step.durationMs / end) * 100}%)`,
          }}
        />
      ))}
    </div>
  );
}

/**
 * A run inline: its title and status as the Runs list names them, the run panel's totals
 * (RunSummaryBody's StatRow) and its steps on one line. With room, the run panel itself.
 */
function Run({
  block,
  expanded = false,
  titled = true,
}: {
  block: RunBlock;
  expanded?: boolean;
  titled?: boolean;
}) {
  const { summary } = block;
  const steps = summary.steps.length + summary.hiddenStepCount;
  return (
    <div className="flex flex-col gap-3">
      {titled ? (
        <div className="flex items-baseline justify-between gap-3">
          <div className="min-w-0 truncate text-sm font-semibold text-fg">{summary.title}</div>
          <StatusDot
            tone={RUN_STATUS_TONE[summary.status]}
            label={RUN_STATUS_LABEL[summary.status]}
            className="shrink-0"
          />
        </div>
      ) : null}
      {expanded ? (
        <RunSummaryBody summary={summary} truncated={block.truncated} fullTraceHref={block.href} />
      ) : (
        <>
          <StatRow
            className="rounded-none border-0"
            stats={[
              { label: "Duration", value: formatDuration(summary.totals.durationMs) },
              { label: "Steps", value: formatInteger(steps) },
              { label: "Tokens", value: formatInteger(summary.totals.tokens) },
              {
                label: "Cost",
                value: costLabel(summary.totals.costUsd, summary.totals.unpricedCalls ?? 0),
              },
            ]}
          />
          <Strip steps={summary.steps} />
          {summary.runError ? (
            <p className="m-0 flex min-w-0 items-center gap-2 text-sm text-fg">
              <StatusDot tone="danger" label="The run failed" className="shrink-0" />
              <code className="truncate font-mono text-xs text-fg-muted">{summary.runError}</code>
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}

type HealthBlock = Extract<ShownBlock, { kind: "health" }>;

/** The score's lead as Agent health draws it: the ring, the verdict, the goal and the trend. */
function Health({ block }: { block: HealthBlock }) {
  if (!block.reading)
    return (
      <div className="flex items-center gap-4">
        <span className="flex size-20 shrink-0">
          <EmptyScoreRing />
        </span>
        <div className="min-w-0">
          <p className="m-0 text-sm font-semibold text-fg">No health score yet</p>
          <p className="m-0 mt-1 text-sm text-fg-muted">
            <Swap
              text={block.line || "Ratel scores the runs once it has read enough of them."}
              wrap
            />
          </p>
        </div>
      </div>
    );
  return (
    <div data-health-score={block.reading.value}>
      <ScoreLead
        score={{ ...block.reading, parts: {} }}
        early={block.early}
        progress={block.progress}
        coverage={block.coverage}
      />
    </div>
  );
}

type DashboardBlock = Extract<ShownBlock, { kind: "dashboard" }>;

function DashboardInline({ block }: { block: DashboardBlock }) {
  return (
    <div>
      <div className="mb-2 flex items-baseline gap-2">
        <Swap text={block.name} className="text-sm font-semibold text-fg" />
        <span className="shrink-0 text-xs text-fg-subtle">{block.widgetCount} widgets</span>
      </div>
      {block.first.length ? <Numbers items={block.first} /> : null}
    </div>
  );
}

function BlockBody({ block }: { block: ShownBlock }) {
  switch (block.kind) {
    case "number":
      return <Numbers items={block.items} />;
    case "chart":
      return <ConsoleBody block={block} height={150} />;
    case "table":
      return <Table block={block} />;
    default:
      return null;
  }
}

// ------------------------------------------------------------------ card

/** Inline height of each block's skeleton, from its kind alone (the arguments arrive before the data). */
const SKELETON: Record<string, number> = {
  number: 52,
  chart: 140,
  table: 150,
  run: 104,
  health: 150,
  dashboard: 110,
};

function Skeleton({ blocks }: { blocks: { kind?: string; chart?: string }[] }) {
  return (
    <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading">
      {blocks.map((block, index) => (
        <div
          key={index}
          style={{
            height:
              block.kind === "chart" && block.chart === "spark"
                ? 52
                : (SKELETON[block.kind ?? ""] ?? 60),
          }}
        >
          <Placeholder className="h-full w-full" />
        </div>
      ))}
    </div>
  );
}

function footerOf(block: ShownBlock): { source: string; href?: string; label: string } {
  switch (block.kind) {
    case "run":
      return { source: block.source, href: block.href, label: "Open in Ratel" };
    case "dashboard":
      return { source: block.source, href: block.href, label: "Open in Ratel" };
    case "health":
      return { source: block.source, href: block.href, label: "Open Agent health" };
    case "cards":
      return { source: block.source, href: block.href, label: "Open in Ratel" };
    default:
      return { source: block.source, href: block.href, label: "Open in Explore" };
  }
}

/**
 * Claude folds an inline frame taller than about 270 px behind its own "Show more" (measured in
 * Claude Code, 2026-12-16). The card stays under it: past the budget it drops its footer first,
 * and only then stops at the budget, with its own way to the side panel.
 */
const INLINE_BUDGET = 260;
const FOOTER_PX = 32;

type Full = "all" | "stage" | null;

/**
 * The card's one button, the same on every card: it pins the card open beside the chat (the host's
 * fullscreen, Claude's side panel), where it stays live. Its counterpart in the panel is Unpin.
 */
function PinButton({ onPin }: { onPin: () => void }) {
  return (
    <Button
      variant="ghost"
      size="sm"
      className="shrink-0"
      title="Keep this card open beside the chat. It stays up to date."
      onClick={onPin}
    >
      <Pin aria-hidden />
      Pin
    </Button>
  );
}

/** Back to the card in the chat. */
function UnpinButton({ ratel }: { ratel: RatelView }) {
  return (
    <Button variant="ghost" size="sm" onClick={() => void ratel.requestDisplayMode("inline")}>
      <PinOff aria-hidden />
      Unpin
    </Button>
  );
}

/** A spark is a key number with its trend: the same stat as a number block. */
function statsOf(block: ShownBlock): NumberItem[] | null {
  if (block.kind === "number") return block.items;
  if (block.kind === "chart" && block.chart === "spark") {
    const values = block.series[0]?.values ?? [];
    const last = [...values].reverse().find((value) => value !== null) ?? null;
    return [{ label: block.title, value: last, unit: block.unit, trend: values }];
  }
  return null;
}

type Unit2 =
  | { kind: "stats"; items: NumberItem[]; title: string | null }
  | { kind: "block"; block: ShownBlock; index: number };

/** Consecutive key numbers become one row of up to four stats; every other block stays itself. */
function unitsOf(blocks: ShownBlock[]): Unit2[] {
  const units: Unit2[] = [];
  blocks.forEach((block, index) => {
    const items = statsOf(block);
    const last = units[units.length - 1];
    if (items && last?.kind === "stats" && last.items.length + items.length <= 4) {
      last.items.push(...items);
      last.title = null;
    } else if (items)
      units.push({
        kind: "stats",
        items: [...items],
        title: block.kind === "number" && items.length > 1 ? block.title : null,
      });
    else units.push({ kind: "block", block, index });
  });
  return units;
}

function FullHeader({ title, href, ratel }: { title: ReactNode; href?: string; ratel: RatelView }) {
  return (
    <header className="mb-4 flex items-center justify-between gap-3">
      <h1 className="min-w-0 truncate text-base font-semibold tracking-tight text-fg">{title}</h1>
      <div className="flex shrink-0 items-center gap-1">
        {href ? (
          <Button variant="ghost" size="sm" onClick={() => ratel.openInConsole(href)}>
            Open in Ratel
          </Button>
        ) : null}
        <UnpinButton ratel={ratel} />
      </div>
    </header>
  );
}

/** What a unit is, to find it in the next version (morph.ts, matchUnits). */
function unitIdOf(unit: Unit2): UnitId {
  if (unit.kind === "stats")
    return { kind: "stats", exact: unit.title ?? unit.items.map((item) => item.label).join("|") };
  const block = unit.block;
  const exact =
    block.kind === "dashboard"
      ? block.name
      : block.kind === "run"
        ? block.traceId
        : "title" in block
          ? String(block.title)
          : block.kind;
  return { kind: block.kind, exact };
}

/** Keys that stay with a unit across versions, so React keeps its element and the element morphs. */
function useUnitKeys(units: Unit2[]): { keys: string[]; ids: UnitId[]; commit: () => void } {
  const ids = units.map(unitIdOf);
  const before = useRef<{ key: string; id: UnitId }[]>([]);
  const count = useRef(0);
  const signature = ids.map((id) => `${id.kind}\u0001${id.exact}`).join("\u0000");
  const keys = useMemo(
    () => matchUnits(before.current, ids, (kind) => `${kind}@${count.current++}`),
    [signature],
  );
  const commit = () => {
    before.current = keys.map((key, at) => ({ key, id: ids[at] }));
  };
  return { keys, ids, commit };
}

/** With reduced motion, a changed unit gets a short wash instead of moving. */
function useWash(keys: string[], signatures: string[], live: boolean): Set<string> {
  const before = useRef<Map<string, string> | null>(null);
  const [washed, setWashed] = useState<Set<string>>(new Set());
  const signature = keys.map((key, at) => `${key}\u0001${signatures[at]}`).join("\u0000");
  useLayoutEffect(() => {
    const was = before.current;
    before.current = new Map(keys.map((key, at) => [key, signatures[at]]));
    if (!live || !was || !reducedMotion()) return;
    const changed = new Set(
      keys.filter((key, at) => was.has(key) && was.get(key) !== signatures[at]),
    );
    if (changed.size === 0) return;
    setWashed(changed);
    const timer = setTimeout(() => setWashed(new Set()), MARK_MS);
    return () => clearTimeout(timer);
  }, [signature, live]);
  return washed;
}

/**
 * Between two versions of a live card. When the units are the same, in the same order, nothing
 * moves: their content changes in place (figures roll, words swap, rows slide). When they differ,
 * the card crossfades: a copy of the old units fades out over the new ones, softened by a slight
 * blur, while the card's height eases to the new one (Morph), and the new units rise in one after
 * the other. The units at the top that stay, in the same order, stay put and change in place. The
 * first composition rises in the same way. A newer version stops all of it where it is. With reduced
 * motion: the new version at once (and the wash, useWash).
 */
function useCrossfade(grid: React.RefObject<HTMLDivElement | null>, keys: string[]) {
  const before = useRef<string[] | null>(null);
  const shot = useRef<{ copy: HTMLElement; stay: number } | null>(null);
  const running = useRef<AnimationPlaybackControls[]>([]);
  const ghost = useRef<HTMLElement | null>(null);
  const signature = keys.join("\u0000");
  const was = before.current;
  if (was && was.join("\u0000") !== signature && grid.current && !reducedMotion()) {
    let stay = 0;
    while (stay < keys.length && stay < was.length && keys[stay] === was[stay]) stay += 1;
    shot.current = { copy: grid.current.cloneNode(true) as HTMLElement, stay };
  }
  useLayoutEffect(() => {
    const first = before.current === null;
    before.current = keys;
    const root = grid.current;
    const change = shot.current;
    shot.current = null;
    if (!root || (!first && !change)) return;
    for (const run of running.current) run.stop();
    running.current = [];
    ghost.current?.remove();
    ghost.current = null;
    if (reducedMotion()) return;
    const units = [...root.children].filter(
      (child): child is HTMLElement =>
        child instanceof HTMLElement && child.dataset.unit !== undefined,
    );
    const stay = change?.stay ?? 0;
    if (change) {
      // The old units that leave or move, over the new ones; those that stay are the live ones.
      const copy = change.copy;
      [...copy.children].forEach((child, at) => {
        if (at < stay) (child as HTMLElement).style.visibility = "hidden";
      });
      Object.assign(copy.style, {
        position: "absolute",
        inset: "0 0 auto 0",
        pointerEvents: "none",
        zIndex: "1",
      });
      copy.setAttribute("aria-hidden", "true");
      copy.inert = true;
      root.parentElement?.appendChild(copy);
      ghost.current = copy;
      const out = animate(copy, { opacity: [1, 0], filter: ["blur(0px)", "blur(3px)"] }, EXIT);
      running.current.push(out);
      void out.then(() => {
        copy.remove();
        if (ghost.current === copy) ghost.current = null;
      });
    }
    units.slice(stay).forEach((unit, at) => {
      unit.style.opacity = "0";
      running.current.push(
        animate(
          unit,
          { opacity: [0, 1], y: [8, 0] },
          first ? { ...INTRO, delay: stagger(at) } : { ...ENTER, delay: CROSS_AT + stagger(at) },
        ),
      );
    });
  }, [signature]);
  useEffect(
    () => () => {
      for (const run of running.current) run.stop();
      ghost.current?.remove();
    },
    [],
  );
}

function Blocks({
  blocks,
  ratel,
  expanded,
  live = false,
}: {
  blocks: ShownBlock[];
  ratel: RatelView;
  /** With room (a side panel): a run shows its steps. */
  expanded?: boolean;
  /** A live card: between versions, the card morphs. */
  live?: boolean;
}) {
  const units = unitsOf(blocks);
  const unitKeys = useUnitKeys(units);
  const keys = unitKeys.keys;
  const washed = useWash(
    keys,
    units.map((unit) => JSON.stringify(unit.kind === "stats" ? unit.items : unit.block)),
    live,
  );
  useLayoutEffect(unitKeys.commit);
  const grid = useRef<HTMLDivElement>(null);
  useCrossfade(grid, keys);
  // A lone stat reads well at half the card's width: two of them share a row.
  const narrow = (unit: Unit2) => unit.kind === "stats" && unit.items.length === 1;
  const half = units.map(() => false);
  for (let at = 0; at + 1 < units.length; ) {
    if (narrow(units[at]) && narrow(units[at + 1])) {
      half[at] = half[at + 1] = true;
      at += 2;
    } else at += 1;
  }
  return (
    <LiveCard.Provider value={live}>
      <style>{STAGE_STYLE}</style>
      <div className="relative">
        <div ref={grid} className="grid grid-cols-1 gap-x-6 gap-y-4 @min-[440px]:grid-cols-2">
          {units.map((unit, at) => (
            <div
              key={keys[at]}
              data-unit={keys[at]}
              className={cn(
                "@container min-w-0 rounded-[6px]",
                !half[at] && "@min-[440px]:col-span-2",
              )}
              style={
                washed.has(keys[at])
                  ? { animation: `ratel-unit-mark ${MARK_MS}ms ease-out` }
                  : undefined
              }
            >
              {unit.kind === "stats" ? (
                <>
                  {unit.title ? <BlockTitle>{unit.title}</BlockTitle> : null}
                  <Numbers items={unit.items} />
                </>
              ) : (
                <>
                  {(unit.block.kind === "chart" && unit.block.chart !== "spark") ||
                  unit.block.kind === "table" ? (
                    <BlockTitle>{unit.block.title}</BlockTitle>
                  ) : null}
                  {unit.block.kind === "run" && expanded ? (
                    <Run block={unit.block} expanded />
                  ) : unit.block.kind === "run" ? (
                    <Run block={unit.block} />
                  ) : unit.block.kind === "health" ? (
                    <Health block={unit.block} />
                  ) : unit.block.kind === "cards" ? (
                    <Cards block={unit.block} ratel={ratel} />
                  ) : unit.block.kind === "dashboard" ? (
                    <DashboardInline block={unit.block} />
                  ) : (
                    <BlockBody block={unit.block} />
                  )}
                </>
              )}
            </div>
          ))}
        </div>
      </div>
    </LiveCard.Provider>
  );
}

/**
 * The open Needs you cards, each the console's own AgentCard: Accept, Dismiss and Not now act
 * through resolve_agent_card, as the Overview does through its server action, and the card shows
 * what it became.
 */
function Cards({ block, ratel }: { block: ShownCards; ratel: RatelView }) {
  const [cards, setCards] = useState(() => block.cards as unknown as NeedsYouCard[]);
  const shown = useRef(block.cards);
  if (shown.current !== block.cards) {
    shown.current = block.cards;
    setCards(block.cards as unknown as NeedsYouCard[]);
  }
  const projectId = decodeURIComponent(block.href.split("/")[2] ?? "");
  async function act(cardId: string, input: CardActInput): Promise<CardActResult> {
    const card = cards.find((each) => each.id === cardId);
    const answer = await ratel.callTool<NeedsYouCard>("resolve_agent_card", {
      cardId,
      ...input,
      ...(input.action === "accept" && card ? { seen: card.seen } : {}),
    });
    if (!answer.ok) return { ok: false, error: answer.error.message };
    const next = answer.value.data;
    setCards((current) => current.map((each) => (each.id === cardId ? next : each)));
    return { ok: true, card: next };
  }
  // The Overview's deck: the open card in front, the others behind it, its own empty state.
  return (
    <NeedsYouCards
      projectId={projectId}
      cards={cards}
      onAct={act}
      emptyDescription="Ratel's agent puts what it proposes and finds here."
      footer={
        block.more > 0 ? (
          <Button
            variant="ghost"
            size="sm"
            className="self-start"
            onClick={() => ratel.openInConsole(block.href)}
          >
            {block.more} more in Ratel
          </Button>
        ) : undefined
      }
    />
  );
}

// ------------------------------------------------------------------ stage

interface StageRef {
  id: string;
  version: number;
  updatedAt: string;
  /** The model's line on what changed in this version (stage_set's change), or null. */
  change?: string | null;
}
interface ShowModel {
  title: string | null;
  blocks: ShownBlock[];
  stage?: StageRef;
  openStage?: boolean;
  /** This call went to the card the person pinned in the side panel (the server's choice). */
  pinnedTo?: boolean;
}

const STAGE_POLL_MS = 1500;
/** The display modes stage_get takes as shownAs. */
const SHOWN_AS = ["inline", "fullscreen", "pip"];
/** Taller than the inline budget plus the host's chrome. */
const EXPANDED_PX = 420;

/**
 * The keyframes of a live card: the wash on a changed unit (reduced motion only), and the fades
 * of a change line, a title and a line that swaps.
 */
const STAGE_STYLE = `@keyframes ratel-unit-mark{from{background:color-mix(in oklab,var(--ds-fg) 9%,transparent);box-shadow:0 0 0 6px color-mix(in oklab,var(--ds-fg) 9%,transparent)}to{background:transparent;box-shadow:0 0 0 6px transparent}}
@keyframes ratel-change-in{from{opacity:0}to{opacity:1}}
@keyframes ratel-fade-out{from{opacity:1}to{opacity:0}}
@keyframes ratel-swap-out{to{opacity:0;transform:translateY(-0.45em);filter:blur(2px)}}
@keyframes ratel-swap-in{from{opacity:0;transform:translateY(0.45em);filter:blur(2px)}}
@keyframes ratel-place-in{from{opacity:0;transform:translateY(0.5em)}}`;

/**
 * One line on what changed from the version before, in the model's own words when stage_set gave
 * them. Without them the blocks show what changed by themselves.
 */
function changeLine(now: ShowModel): string | null {
  return now.stage && now.stage.version > 1 ? (now.stage.change ?? null) : null;
}

/** The change line under the card's title, faded in at each version. */
function ChangeLine({ text, version }: { text: string | null; version: number }) {
  if (!text) return null;
  return (
    <div
      key={version}
      className="mt-0.5 truncate text-xs text-fg-muted"
      style={{ animation: `ratel-change-in 200ms ${EASE_OUT}` }}
    >
      <span
        className="mr-1.5 inline-block size-1.5 rounded-full bg-chart-2 align-middle"
        aria-hidden
      />
      {text}
    </div>
  );
}

function stageContext(stage: StageRef, title: string | null): string {
  return `The live Ratel card, stage ${stage.id}${title ? `, shows "${title}"` : ""}. To change what it shows, call stage_set with stageId "${stage.id}"; do not call show for it.`;
}

/**
 * A frame taller than any inline card: the host's own expanded panel (Claude's ⤢), which still
 * says inline. An inline card reports at most the budget, so its frame never gets this tall.
 */
function useTallFrame(): boolean {
  const [tall, setTall] = useState(
    () => typeof window !== "undefined" && window.innerHeight > EXPANDED_PX,
  );
  useEffect(() => {
    const check = () => setTall(window.innerHeight > EXPANDED_PX);
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, []);
  return tall;
}

/** The stage's blocks with the room of a side panel: a lone dashboard as the console draws it, a run with its steps. */
function StageBlocks({ blocks, ratel }: { blocks: ShownBlock[]; ratel: RatelView }) {
  const only = blocks.length === 1 ? blocks[0] : null;
  if (only?.kind === "dashboard")
    return (
      <Dashboard
        result={{ view: only.console } as unknown as ToolSuccess}
        openInConsole={ratel.openInConsole}
      />
    );
  return <Blocks blocks={blocks} ratel={ratel} expanded live />;
}

/** Questions that follow from what the card shows, first block first: at most three. */
const FOLLOW_UPS: Partial<Record<ShownBlock["kind"], string[]>> = {
  health: [
    "What should we fix first?",
    "Show the error rate over the last 7 days",
    "Show me a run that failed",
  ],
  cards: ["Walk me through the first card", "Which of these matters most?"],
  run: ["Why did this run fail?", "Show other runs that failed the same way"],
  number: ["Break this down by agent", "Compare it with the week before"],
  chart: ["Break this down by agent", "What changed on the worst day?"],
  table: ["Show the top row over time", "Show me a run from the top row"],
};

function followUpsOf(blocks: ShownBlock[]): string[] {
  const all = blocks.flatMap((block) => FOLLOW_UPS[block.kind] ?? []);
  return [...new Set(all)].slice(0, 3);
}

/**
 * Under a short pinned card: what to ask next. A question goes into the chat as the person's
 * message (ui/message), and the answer comes back to this card.
 */
function FollowUps({ blocks, ratel }: { blocks: ShownBlock[]; ratel: RatelView }) {
  const questions = followUpsOf(blocks);
  const [refused, setRefused] = useState(false);
  if (questions.length === 0) return null;
  return (
    <section className="mt-8 mb-6" aria-label="Ask a follow-up">
      <h2 className="m-0 text-sm font-medium text-fg">Ask a follow-up</h2>
      <p className="mt-1 mb-3 text-xs text-fg-subtle">
        {refused
          ? "Type it in the chat. The answer appears in this card."
          : "This card stays pinned and changes with each answer."}
      </p>
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
        {questions.map((question) => (
          <li key={question}>
            <Button
              variant="outline"
              size="sm"
              className="w-full justify-between text-left"
              onClick={async () => setRefused(!(await ratel.askAgent(question)))}
            >
              <span className="truncate">{question}</span>
              <ArrowUpRight aria-hidden />
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Stage({
  model,
  ratel,
  change,
}: {
  model: ShowModel & { stage: StageRef };
  ratel: RatelView;
  change: string | null;
}) {
  const footer = model.blocks.map(footerOf);
  const href = footer.length === 1 ? footer[0].href : undefined;
  // A dashboard draws its own header, with its name and its way to Ratel.
  const ownHeader =
    model.blocks.length === 1 &&
    model.blocks[0].kind === "dashboard" &&
    model.blocks[0].console !== undefined;
  // A short card leaves most of the panel empty: the room goes to questions to ask next.
  const content = useRef<HTMLDivElement>(null);
  const [roomy, setRoomy] = useState(false);
  useLayoutEffect(() => {
    const node = content.current;
    if (!node) return;
    const measure = () => setRoomy(node.offsetHeight < window.innerHeight * 0.5);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);
  return (
    <main className="@container flex min-h-[var(--host-height,100vh)] flex-col bg-app px-5 py-4 text-sm text-fg antialiased">
      <style>{STAGE_STYLE}</style>
      <header className="mb-4 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 hidden={ownHeader} className="m-0 text-base font-semibold tracking-tight text-fg">
            <Swap text={model.title ?? "Ratel"} live />
          </h1>
          <ChangeLine text={change} version={model.stage.version} />
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <LiveMark />
          {href && !ownHeader ? (
            <Button variant="ghost" size="sm" onClick={() => ratel.openInConsole(href)}>
              Open in Ratel
            </Button>
          ) : null}
          {ratel.displayMode === "fullscreen" ? <UnpinButton ratel={ratel} /> : null}
        </div>
      </header>
      <div ref={content}>
        <Morph active>
          <StageBlocks blocks={model.blocks} ratel={ratel} />
        </Morph>
      </div>
      {roomy && ratel.displayMode === "fullscreen" ? (
        <FollowUps blocks={model.blocks} ratel={ratel} />
      ) : null}
      <footer className="mt-auto border-t border-line pt-2 text-xs text-fg-subtle">
        {sourcesOf(footer)}
      </footer>
    </main>
  );
}

/**
 * The stage's live content while it is the side panel: stage_get every 1.5 s while the document
 * is visible, one call at a time, kept when the version moved.
 */
/** PROTOTYPE (diagnostics): what the poll is doing, shown on the card while the stage is tried in hosts. */
interface PollStatus {
  polling: boolean;
  calls: number;
  last: string;
}

function useStagePoll(
  ratel: RatelView,
  stage: StageRef | undefined,
  active: boolean,
  onChange: (model: ShowModel) => void,
): PollStatus {
  const version = useRef(stage?.version ?? 0);
  version.current = Math.max(version.current, stage?.version ?? 0);
  const changed = useRef(onChange);
  changed.current = onChange;
  const mode = useRef(ratel.displayMode);
  mode.current = ratel.displayMode;
  const [status, setStatus] = useState<PollStatus>({
    polling: false,
    calls: 0,
    last: "no stage_get yet",
  });
  // A change of display mode, or of being on screen, is reported at once, not at the next tick.
  const nudge = useRef<() => void>(() => undefined);
  useEffect(() => nudge.current(), [ratel.displayMode]);
  // This card's own id: a stage can have several cards, each reporting where it is.
  const viewId = useRef(Math.random().toString(36).slice(2, 10));
  // On screen: a quarter of the card (or 120 px) in the viewport, as the host page scrolls.
  const onScreen = useRef(true);
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        const now =
          entry.isIntersecting &&
          (entry.intersectionRatio >= 0.25 || entry.intersectionRect.height >= 120);
        if (now === onScreen.current) return;
        onScreen.current = now;
        nudge.current();
      },
      { threshold: [0, 0.1, 0.25, 0.5, 1] },
    );
    observer.observe(document.body);
    return () => observer.disconnect();
  }, []);
  const id = stage?.id;
  const { callTool } = ratel;
  useEffect(() => {
    if (!active || !id) {
      setStatus((current) => ({ ...current, polling: false }));
      return;
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    let calls = 0;
    const tick = async () => {
      timer = null;
      if (stopped) return;
      if (document.visibilityState !== "visible") {
        setStatus((current) => ({
          ...current,
          polling: false,
          last: `paused: document ${document.visibilityState}`,
        }));
        // One last report before the pause, so the server knows nobody sees this card.
        void callTool("stage_get", {
          stageId: id,
          since: version.current,
          viewId: viewId.current,
          inView: false,
        }).catch(() => undefined);
        return;
      }
      setStatus((current) => ({ ...current, polling: true }));
      calls += 1;
      const at = new Date().toLocaleTimeString("en-US", { hour12: false });
      const where = `${mode.current} ${window.innerWidth}x${window.innerHeight}`;
      let answer: Awaited<ReturnType<typeof callTool>>;
      try {
        answer = await callTool("stage_get", {
          stageId: id,
          since: version.current,
          view: where,
          viewId: viewId.current,
          inView: onScreen.current && document.visibilityState === "visible",
          ...(SHOWN_AS.includes(mode.current as never) ? { shownAs: mode.current } : {}),
        });
      } catch (cause) {
        answer = {
          ok: false,
          error: { code: "threw", message: cause instanceof Error ? cause.message : String(cause) },
        };
      }
      if (stopped) return;
      const next = answer.ok ? (answer.value.view as ShowModel | undefined) : undefined;
      const data = answer.ok
        ? (answer.value.data as { version?: number; changed?: boolean } | null)
        : null;
      setStatus({
        polling: true,
        calls,
        last: answer.ok
          ? `stage_get #${calls} ok v${data?.version ?? "?"}${data?.changed ? " changed" : ""} at ${at}`
          : `stage_get #${calls} failed at ${at}: ${answer.error.code} ${answer.error.message}`.slice(
              0,
              160,
            ),
      });
      if (next?.stage && next.stage.version > version.current) {
        version.current = next.stage.version;
        changed.current(next);
      }
      timer = setTimeout(() => void tick(), STAGE_POLL_MS);
    };
    const wake = () => {
      if (document.visibilityState === "visible" && timer === null) void tick();
      else if (document.visibilityState !== "visible") nudge.current();
    };
    let busy = false;
    nudge.current = () => {
      if (busy || stopped) return;
      if (timer) clearTimeout(timer);
      timer = null;
      busy = true;
      void tick().finally(() => {
        busy = false;
      });
    };
    void tick();
    document.addEventListener("visibilitychange", wake);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [active, id, callTool]);
  return status;
}

/** A live card says so, quietly: it changes on its own. */
function LiveMark() {
  return <StatusDot tone="success" label="Live" className="shrink-0 px-1 text-xs" />;
}

/** The blocks' sources in one line, each named once: "Ratel · cost, error rate". */
function sourcesOf(footer: { source: string }[]): string {
  const names = [
    ...new Set(
      footer
        .map((entry) => entry.source.replace(/^Ratel · /, "").replace(/_/g, " "))
        .filter(Boolean),
    ),
  ];
  return names.length ? `Ratel · ${names.join(", ")}` : "";
}

function Card() {
  const ratel = useRatelView();
  const { state } = ratel;
  const [full, setFull] = useState<Full>(null);
  const result = state.result?.view as ShowModel | undefined;
  // The stage's latest content, once stage_get moved it past the result.
  const [live, setLive] = useState<ShowModel | null>(null);
  const model = live ?? result;
  const stage = model?.stage;
  const inputBlocks =
    (state.input?.blocks as { kind?: string; chart?: string }[] | undefined) ?? [];
  const title = model?.title ?? (state.input?.title as string | undefined) ?? null;
  const fullscreen = ratel.displayMode === "fullscreen" && full !== null;

  // Back inline when the host leaves fullscreen (its own close button).
  useEffect(() => {
    if (ratel.displayMode !== "fullscreen") setFull(null);
  }, [ratel.displayMode]);

  // A live card: opened with stage:true, or moved to fullscreen by the person. It polls in any mode.
  const [pinned, setPinned] = useState(false);
  const isLive = stage !== undefined && (result?.openStage === true || pinned);
  const tall = useTallFrame();
  const staged =
    stage !== undefined &&
    ((full === "stage" && ratel.displayMode === "fullscreen") || (isLive && tall));
  // Refused fullscreen: a quiet hint where the button was, never a link out.
  const [hint, setHint] = useState<string | null>(null);
  useStagePoll(ratel, stage, isLive, (next) => {
    setLive(next);
    // The model's view of the panel follows it, so a later turn names what is on it now.
    if (next.stage)
      void ratel.setContext(stageContext(next.stage, next.title), { stageId: next.stage.id });
  });

  // The content's own height, which the budget below never changes.
  const body = useRef<HTMLDivElement>(null);
  const [natural, setNatural] = useState(0);
  // Past the budget the card scrolls inside; the fade stays until its end.
  const [atEnd, setAtEnd] = useState(false);
  useLayoutEffect(() => {
    const node = body.current;
    if (!node) return;
    const measure = () => setNatural(node.offsetHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [fullscreen, model]);

  const openFull = async (which: Exclude<Full, null>) => {
    setFull(which);
    const mode = await ratel.requestDisplayMode("fullscreen");
    if (mode !== "fullscreen") {
      setFull(null);
      // The host keeps cards in the chat: the card stays live there, and ⤢ makes it taller.
      if (stage) setPinned(true);
      setHint("This app keeps cards in the chat. Expand it with ⤢.");
      return;
    }
    if (which === "stage" && stage) {
      setPinned(true);
      void ratel.setContext(stageContext(stage, model?.title ?? null), { stageId: stage.id });
    }
  };

  // show({ stage: true }): to fullscreen on its own, once, where the host offers it; else it stays a live card.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || !result?.openStage || !result.stage || !ratel.app) return;
    opened.current = true;
    if (ratel.displayModes.includes("fullscreen")) void openFull("stage");
    else
      void ratel.setContext(stageContext(result.stage, result.title ?? null), {
        stageId: result.stage.id,
      });
  }, [result, ratel.app, ratel.displayModes]);

  const footer = useMemo(() => (model?.blocks ?? []).map(footerOf), [model]);

  // The states every view shows the same way (shell/view-frame.tsx), in the card's own padding.
  if (state.status === "error" && state.error) {
    return (
      <main className="bg-app p-3 text-sm text-fg antialiased">
        <Callout tone="danger" title={ERROR_TITLES[state.error.code] ?? "Something went wrong"}>
          {state.error.message}
        </Callout>
      </main>
    );
  }
  if (state.status === "cancelled" && !model) {
    return (
      <main className="bg-app text-sm text-fg antialiased">
        <EmptyState
          icon={CircleSlash}
          title="Cancelled"
          description={state.reason ?? "The call was stopped before it finished."}
          className="py-6"
        />
      </main>
    );
  }

  // This call went to the pinned card: the chat gets one line that points to it.
  if (result?.pinnedTo)
    return (
      <main className="bg-app text-sm text-fg antialiased">
        <div className="flex h-9 items-center gap-2 px-3.5 text-xs text-fg-subtle">
          <Pin aria-hidden className="size-3.5 shrink-0" />
          <span className="shrink-0">Shown in the pinned card</span>
          {result.title ? (
            <span className="min-w-0 truncate text-fg-muted">· {result.title}</span>
          ) : null}
        </div>
      </main>
    );

  const change = model && isLive ? changeLine(model) : null;

  if (staged && model?.stage)
    return <Stage model={model as ShowModel & { stage: StageRef }} ratel={ratel} change={change} />;

  if (fullscreen && model) {
    const only = model.blocks.length === 1 ? model.blocks[0] : null;
    return (
      <main className="@container min-h-[var(--host-height,100vh)] bg-app px-5 py-4 text-sm text-fg antialiased">
        {only?.kind === "dashboard" ? (
          <>
            <div className="-mt-1 mb-1 flex justify-end">
              <UnpinButton ratel={ratel} />
            </div>
            <Dashboard
              result={{ view: only.console } as unknown as ToolSuccess}
              openInConsole={ratel.openInConsole}
            />
          </>
        ) : (
          <>
            <FullHeader
              title={title ?? "Ratel"}
              href={footer.length === 1 ? footer[0].href : undefined}
              ratel={ratel}
            />
            <Blocks blocks={model.blocks} ratel={ratel} expanded />
          </>
        )}
      </main>
    );
  }

  // Under the budget with its footer, else stopped at it: the footer, and its Pin, always show.
  const clipped = model !== undefined && natural + FOOTER_PX > INLINE_BUDGET;
  const href = footer.length === 1 ? footer[0].href : undefined;
  const sources = sourcesOf(footer);

  return (
    <main className="@container bg-app text-sm text-fg antialiased">
      <div
        className={cn(
          "relative",
          clipped ? "overflow-y-auto overscroll-contain" : "overflow-hidden",
        )}
        style={clipped ? { maxHeight: INLINE_BUDGET - FOOTER_PX } : undefined}
        onScroll={(event) => {
          const node = event.currentTarget;
          setAtEnd(node.scrollTop + node.clientHeight >= node.scrollHeight - 4);
        }}
      >
        <Morph active={isLive}>
          <div ref={body} className="px-3.5 pt-3 pb-2.5">
            {isLive ? <style>{STAGE_STYLE}</style> : null}
            {title || isLive ? (
              <div className="mb-2">
                <div className="flex items-baseline justify-between gap-2">
                  <Swap
                    text={title ?? ""}
                    live={isLive}
                    className="text-sm font-semibold text-fg"
                  />
                  {isLive && stage ? <LiveMark /> : null}
                </div>
                {isLive && stage ? <ChangeLine text={change} version={stage.version} /> : null}
              </div>
            ) : null}
            {!model ? (
              <Skeleton blocks={inputBlocks.length ? inputBlocks : [{ kind: "number" }]} />
            ) : (
              <Blocks blocks={model.blocks} ratel={ratel} live={isLive} />
            )}
          </div>
        </Morph>
        {clipped && !atEnd ? (
          <div className="pointer-events-none sticky inset-x-0 bottom-0 -mt-10 h-10 bg-gradient-to-t from-app" />
        ) : null}
      </div>
      {model ? (
        <footer className="flex h-8 items-center justify-between gap-2 border-t border-line pr-1.5 pl-3.5 text-xs text-fg-subtle">
          {hint ? (
            <span className="min-w-0 truncate">{hint}</span>
          ) : href ? (
            <button
              type="button"
              className="min-w-0 truncate text-left hover:text-fg hover:underline"
              title={footer[0].label}
              onClick={() => ratel.openInConsole(href)}
            >
              {sources}
            </button>
          ) : (
            <span className="min-w-0 truncate">{sources}</span>
          )}
          {hint ? null : <PinButton onPin={() => void openFull(stage ? "stage" : "all")} />}
        </footer>
      ) : null}
    </main>
  );
}

mountView({ name: "show", bindings: view.bindings }, <Card />);
