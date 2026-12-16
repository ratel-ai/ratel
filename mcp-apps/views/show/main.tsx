"use client";

/**
 * The `show` card. Each block draws only what the server resolved
 * (`_meta["sh.ratel/view"].blocks`, web/src/lib/mcp/show/blocks.ts); the
 * arguments arrive first (tool-input), so the skeleton already has each block's
 * height. The shell reports the card's height (size-changed) and the host
 * follows, up to INLINE_BUDGET; past it the card scrolls inside. The dashboard
 * and the run open full screen only on a click.
 */
import { Button } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { DataTable } from "@ratel/design-system/data-table";
import { type StatProps, StatRow } from "@ratel/design-system/stat-row";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { WidgetBody } from "@/components/console/dashboards/WidgetBody";
import { KIND_DOT } from "@/components/console/traces/kind";
import type { ShownBlock } from "@/lib/mcp/show/blocks";
import type { MetricUnit } from "@/lib/synthesis/metrics/catalog";
import {
  formatCompact,
  formatDay,
  formatDuration,
  formatInteger,
  formatMoney,
  formatPercent,
} from "@/lib/synthesis/traces/v2/format";
import type { DashboardRange } from "@/lib/views/dashboards/links";
import type { DashboardFilters, WidgetInput, WidgetResult } from "@/lib/views/dashboards/types";
import { type RatelView, useRatelView } from "../../shell/bridge";
import { mountView } from "../../shell/mount";
import type { ToolSuccess } from "../../shell/state";
import { Dashboard } from "../dashboard/dashboard";
import view from "./bindings";

type Unit = MetricUnit | "text";

function fmt(value: number | null | undefined, unit: Unit): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "–";
  switch (unit) {
    case "usd":
      return formatMoney(value);
    case "ms":
      return formatDuration(value);
    case "ratio":
      return formatPercent(value);
    case "count":
    case "tokens":
      return Math.abs(value) < 100_000 ? formatInteger(value) : formatCompact(value);
    default:
      return Math.abs(value) < 10_000
        ? value.toLocaleString("en-US", { maximumFractionDigits: 2 })
        : formatCompact(value);
  }
}

function bucketLabel(start: string): string {
  return /^\d{4}-\d{2}-\d{2}/.test(start) ? formatDay(start.slice(0, 10)) : start;
}

// ------------------------------------------------------------------ blocks

function BlockTitle({ children }: { children: ReactNode }) {
  return <div className="mb-1.5 text-xs font-medium text-fg-subtle">{children}</div>;
}

type NumberItem = Extract<ShownBlock, { kind: "number" }>["items"][number];

function statOf(item: NumberItem): StatProps {
  const change =
    item.previous !== undefined &&
    item.previous !== null &&
    item.value !== null &&
    item.previous !== 0
      ? Math.round(((item.value - item.previous) / Math.abs(item.previous)) * 100)
      : null;
  return {
    label: item.label,
    value: fmt(item.value, item.unit),
    ...(item.trend && item.trend.length > 2
      ? { trend: <Line values={item.trend} height={28} color="var(--ds-chart-1)" /> }
      : {}),
    ...(change !== null
      ? {
          delta: {
            value: `${change > 0 ? "+" : change < 0 ? "−" : ""}${Math.abs(change)}%`,
            direction: change > 0 ? "up" : change < 0 ? "down" : "flat",
            good: null,
            label: "vs the window before",
          },
        }
      : {}),
  };
}

/** The console's own key numbers (DESIGN.md, Numbers): one to four in a row. */
function Numbers({ items }: { items: NumberItem[] }) {
  const wide =
    ["", "", "@min-[420px]:grid-cols-2", "@min-[480px]:grid-cols-3", "@min-[560px]:grid-cols-4"][
      items.length
    ] ?? "";
  return (
    <StatRow
      stats={items.map(statOf)}
      className={cn(
        items.length === 1 && "grid-cols-1",
        wide,
        "@min-[420px]:[&>*:last-child:nth-child(odd)]:col-span-1",
      )}
    />
  );
}

/** The DS categorical palette, in its fixed order (DESIGN.md, Data visualization). */
const SERIES_COLORS = ["var(--ds-chart-1)", "var(--ds-chart-2)", "var(--ds-chart-3)"];

type ChartBlock = Extract<ShownBlock, { kind: "chart" }>;

/** A key number with its trend beside it: the label and value as the console's Stat, the line at full width. */
function Spark({ block }: { block: ChartBlock }) {
  const values = block.series[0]?.values ?? [];
  const last = [...values].reverse().find((value) => value !== null) ?? null;
  return (
    <div className="flex items-center gap-4">
      <div className="shrink-0">
        <div className="text-xs font-medium text-fg-subtle">{block.title}</div>
        <div className="numeral mt-1 text-fg">{fmt(last, block.unit)}</div>
      </div>
      <div className="min-w-0 flex-1">
        <Line values={values} height={44} color="var(--ds-chart-1)" />
      </div>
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

function Line({
  values,
  height,
  color,
  max,
}: {
  values: (number | null)[];
  height: number;
  color: string;
  max?: number;
}) {
  const top = max ?? Math.max(0, ...values.map((value) => value ?? 0));
  const n = Math.max(1, values.length - 1);
  const points = values
    .map((value, index) =>
      value === null
        ? null
        : `${(index / n) * 100},${height - (top > 0 ? (value / top) * (height - 2) : 0) - 1}`,
    )
    .filter(Boolean)
    .join(" ");
  return (
    <svg
      viewBox={`0 0 100 ${height}`}
      preserveAspectRatio="none"
      className="block w-full"
      style={{ height }}
      aria-hidden
    >
      <polyline
        fill="none"
        stroke={color}
        strokeWidth={1.5}
        vectorEffect="non-scaling-stroke"
        points={points}
      />
    </svg>
  );
}

function Chart({ block, height = 120 }: { block: ChartBlock; height?: number }) {
  if (block.chart === "spark") return <Spark block={block} />;
  const all = block.series.flatMap((series) => series.values.map((value) => value ?? 0));
  const max = Math.max(0, ...all);
  const ticks = [0, Math.round(block.buckets.length / 2), block.buckets.length - 1].filter(
    (value, index, list) => value >= 0 && list.indexOf(value) === index,
  );
  return (
    <figure className="m-0">
      {block.series.length > 1 ? (
        <ul className="mb-1.5 flex flex-wrap gap-x-3 text-xs text-fg-muted">
          {block.series.map((series, index) => (
            <li key={series.name} className="inline-flex items-center gap-1">
              <span className="size-2 rounded-[2px]" style={{ background: SERIES_COLORS[index] }} />
              {series.name}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="relative">
        <span className="absolute top-0 left-0 text-xs text-fg-subtle tabular-nums">
          {fmt(max, block.unit)}
        </span>
        {block.chart === "bar" ? (
          <div className="flex items-end gap-px pt-4" style={{ height }}>
            {(block.series[0]?.values ?? []).map((value, index) => (
              <span
                key={index}
                className="block flex-1 rounded-t-[2px] bg-chart-1"
                style={{ height: `${max > 0 ? ((value ?? 0) / max) * 100 : 0}%` }}
                title={`${bucketLabel(block.buckets[index] ?? "")}: ${fmt(value, block.unit)}`}
              />
            ))}
          </div>
        ) : (
          <div className="pt-4">
            <div className="relative" style={{ height: height - 16 }}>
              {block.series.map((series, index) => (
                <div key={series.name} className="absolute inset-0">
                  <Line
                    values={series.values}
                    height={height - 16}
                    color={SERIES_COLORS[index]}
                    max={max}
                  />
                </div>
              ))}
            </div>
          </div>
        )}
        <div className="relative mt-1 h-4 text-xs text-fg-subtle">
          {ticks.map((index) => (
            <span
              key={index}
              className="absolute whitespace-nowrap"
              style={{
                left: `${(index / Math.max(1, block.buckets.length - 1)) * 100}%`,
                transform:
                  index === 0
                    ? "none"
                    : index === block.buckets.length - 1
                      ? "translateX(-100%)"
                      : "translateX(-50%)",
              }}
            >
              {bucketLabel(block.buckets[index] ?? "")}
            </span>
          ))}
        </div>
      </div>
    </figure>
  );
}

type TableBlock = Extract<ShownBlock, { kind: "table" }>;

function Table({ block, onMore }: { block: TableBlock; onMore?: () => void }) {
  const rows = block.rows.map((cells, index) => ({ index, cells }));
  return (
    <div>
      <DataTable
        caption={block.title}
        density="compact"
        rows={rows}
        rowKey={({ index }) => String(index)}
        columns={block.columns.map((column, at) => ({
          id: String(at),
          header: column.name,
          align: column.unit === "text" ? ("left" as const) : ("right" as const),
          cell: ({ cells }: { cells: (typeof block.rows)[number] }) => {
            const cell = cells[at];
            return column.unit === "text" ? (
              String(cell ?? "–")
            ) : (
              <span className="tabular-nums">
                {fmt(cell === null ? null : Number(cell), column.unit)}
              </span>
            );
          },
        }))}
      />
      {block.more > 0 ? (
        <Button variant="ghost" size="sm" className="mt-1" onClick={onMore}>
          {block.more} more in Ratel
        </Button>
      ) : null}
    </div>
  );
}

type RunBlock = Extract<ShownBlock, { kind: "run" }>;

/** get_run_summary's kinds, in the console's words (StepKind). */
const STEP_KIND: Record<string, keyof typeof KIND_DOT> = {
  llm: "model",
  model: "model",
  tool: "tool",
  search: "search",
  agent: "agent",
  decision: "decision",
};

/** The console's colour for a step (components/console/traces/kind.ts): one per kind, danger when it failed. */
function stepClass(step: RunBlock["steps"][number]): string {
  return step.failed ? "bg-danger" : KIND_DOT[STEP_KIND[step.kind] ?? "step"];
}

function Strip({ steps }: { steps: RunBlock["steps"] }) {
  const end = Math.max(1, ...steps.map((step) => step.offsetMs + step.durationMs));
  return (
    <div className="relative h-1.5 overflow-hidden rounded-[2px] bg-hover" aria-hidden>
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

function statusTone(status: string): string {
  if (/error|fail/i.test(status)) return "text-danger";
  if (/ok|complet|success/i.test(status)) return "text-success";
  return "text-fg";
}

function Run({
  block,
  onReplay,
  titled = true,
}: {
  block: RunBlock;
  onReplay?: () => void;
  titled?: boolean;
}) {
  return (
    <div>
      <div className={cn("mb-1 flex items-baseline justify-between gap-2", !titled && "hidden")}>
        <div className="min-w-0 truncate text-sm font-medium text-fg">{block.title}</div>
        <div className="shrink-0 text-xs text-fg-subtle">
          {block.startedAt
            ? new Date(block.startedAt).toLocaleString("en-US", {
                dateStyle: "medium",
                timeStyle: "short",
              })
            : ""}
        </div>
      </div>
      <div className="grid grid-cols-4 gap-2">
        <div className="text-xs text-fg-subtle">
          Status
          <div className={cn("text-sm font-medium capitalize", statusTone(block.status))}>
            {block.status}
          </div>
        </div>
        <div className="text-xs text-fg-subtle">
          Duration
          <div className="text-sm text-fg tabular-nums">{fmt(block.totals.durationMs, "ms")}</div>
        </div>
        <div className="text-xs text-fg-subtle">
          Tokens
          <div className="text-sm text-fg tabular-nums">{fmt(block.totals.tokens, "tokens")}</div>
        </div>
        <div className="text-xs text-fg-subtle">
          Cost<div className="text-sm text-fg tabular-nums">{fmt(block.totals.costUsd, "usd")}</div>
        </div>
      </div>
      <div className="mt-2">
        <Strip steps={block.steps} />
      </div>
      {block.error ? <div className="mt-1 truncate text-xs text-danger">{block.error}</div> : null}
      {onReplay ? (
        <Button size="sm" className="mt-2" onClick={onReplay}>
          Show the steps
        </Button>
      ) : null}
    </div>
  );
}

function Waterfall({ block }: { block: RunBlock }) {
  const end = Math.max(1, ...block.steps.map((step) => step.offsetMs + step.durationMs));
  return (
    <div className="flex flex-col gap-1">
      {block.steps.map((step, index) => (
        <div
          key={index}
          className="grid h-7 grid-cols-[minmax(0,40%)_minmax(0,1fr)_4rem] items-center gap-3 text-ui"
        >
          <span className="flex min-w-0 items-center gap-2">
            <span className={cn("size-1.5 shrink-0 rounded-full", stepClass(step))} />
            <span className="shrink-0 text-fg-subtle">{STEP_KIND[step.kind] ?? step.kind}</span>
            <span className="truncate text-fg">{step.title}</span>
            {step.failed ? <span className="shrink-0 text-xs text-danger">failed</span> : null}
          </span>
          <span className="relative h-full">
            <span
              className={cn(
                "absolute top-1/2 h-1.5 -translate-y-1/2 rounded-[2px] opacity-80",
                stepClass(step),
              )}
              style={{
                left: `${(step.offsetMs / end) * 100}%`,
                width: `max(2px, ${(step.durationMs / end) * 100}%)`,
              }}
            />
          </span>
          <span className="text-right text-fg-muted tabular-nums">
            {fmt(step.durationMs, "ms")}
          </span>
        </div>
      ))}
      {block.hiddenSteps > 0 ? (
        <div className="text-xs text-fg-subtle">{block.hiddenSteps} more steps in Ratel</div>
      ) : null}
    </div>
  );
}

type HealthBlock = Extract<ShownBlock, { kind: "health" }>;

function Health({ block, onAsk }: { block: HealthBlock; onAsk: (title: string) => void }) {
  return (
    <div className="@min-[520px]:grid @min-[520px]:grid-cols-[11rem_minmax(0,1fr)] @min-[520px]:gap-4">
      <div className="flex items-baseline gap-3">
        <div className="numeral text-fg">{block.score ? block.score.value : "–"}</div>
        <div className="min-w-0 text-xs text-fg-subtle">
          <span className="text-fg-muted capitalize">{block.score?.band ?? "No score yet"}</span>
          {block.score?.change
            ? ` · ${block.score.change > 0 ? "+" : ""}${block.score.change} pts`
            : ""}
          <div className="truncate">{block.line}</div>
        </div>
      </div>
      <ul className="mt-2 @min-[520px]:mt-0 @min-[520px]:[&>li:first-child]:border-t-0">
        {block.issues.map((issue, index) => (
          <li
            key={index}
            className="flex h-8 items-center justify-between gap-2 border-t border-line text-ui"
          >
            <span className="min-w-0 truncate text-fg">
              {issue.title}
              {issue.about ? <span className="text-fg-subtle"> · {issue.about}</span> : null}
            </span>
            <span className="flex shrink-0 items-center gap-2">
              {issue.points ? (
                <span className="text-fg-subtle tabular-nums">+{issue.points}&nbsp;pts</span>
              ) : null}
              <Button variant="ghost" size="sm" onClick={() => onAsk(issue.title)}>
                Ask to fix
              </Button>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

type DashboardBlock = Extract<ShownBlock, { kind: "dashboard" }>;

function DashboardInline({
  block,
  onOpen,
  label,
}: {
  block: DashboardBlock;
  onOpen: () => void;
  label: string;
}) {
  return (
    <div>
      <div className="mb-2 text-sm">
        <span className="font-semibold text-fg">{block.name}</span>
        <span className="text-xs text-fg-subtle"> · {block.widgetCount} widgets</span>
      </div>
      {block.first.length ? <Numbers items={block.first} /> : null}
      <Button size="sm" className="mt-2" onClick={onOpen}>
        {label}
      </Button>
    </div>
  );
}

function BlockBody({ block, ratel }: { block: ShownBlock; ratel: RatelView }) {
  switch (block.kind) {
    case "number":
      return <Numbers items={block.items} />;
    case "chart":
      if (block.chart !== "spark" && block.console)
        return <ConsoleBody block={block} height={150} />;
      return <Chart block={block} height={block.chart === "spark" ? 36 : 120} />;
    case "table":
      if (block.console) return <ConsoleBody block={block} />;
      return <Table block={block} onMore={() => block.href && ratel.openInConsole(block.href)} />;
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
    <div className="flex flex-col gap-3" aria-busy="true">
      {blocks.map((block, index) => (
        <div
          key={index}
          className="animate-pulse rounded-md bg-[var(--ds-hover)]"
          style={{
            height:
              block.kind === "chart" && block.chart === "spark"
                ? 36
                : (SKELETON[block.kind ?? ""] ?? 60),
          }}
        />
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
      return { source: block.source, href: block.href, label: "Agent health" };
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

type Full = number | "all" | null;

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

type Row =
  | { kind: "stats"; items: NumberItem[]; title: string | null }
  | { kind: "block"; block: ShownBlock; index: number };

/** Consecutive key numbers become one row of up to four stats; every other block stays itself. */
function unitsOf(blocks: ShownBlock[]): Row[] {
  const units: Row[] = [];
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
        <Button variant="ghost" size="sm" onClick={() => void ratel.requestDisplayMode("inline")}>
          Close
        </Button>
      </div>
    </header>
  );
}

function Blocks({
  blocks,
  ratel,
  openFull,
}: {
  blocks: ShownBlock[];
  ratel: RatelView;
  openFull?: (index: number) => void;
}) {
  const canFull = openFull && ratel.displayModes.includes("fullscreen");
  const units = unitsOf(blocks);
  // A lone stat or a health block reads well at half the card's width: two of them share a row.
  const narrow = (unit: Row) =>
    (unit.kind === "stats" && unit.items.length === 1) ||
    (unit.kind === "block" && unit.block.kind === "health");
  const half = units.map(() => false);
  for (let at = 0; at + 1 < units.length; ) {
    if (narrow(units[at]) && narrow(units[at + 1])) {
      half[at] = half[at + 1] = true;
      at += 2;
    } else at += 1;
  }
  return (
    <div className="grid grid-cols-1 gap-x-6 gap-y-4 @min-[600px]:grid-cols-2">
      {units.map((unit, at) => (
        <div key={at} className={cn("@container min-w-0", !half[at] && "@min-[600px]:col-span-2")}>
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
              {unit.block.kind === "run" ? (
                <Run
                  block={unit.block}
                  onReplay={canFull ? () => openFull(unit.index) : undefined}
                />
              ) : unit.block.kind === "health" ? (
                <Health
                  block={unit.block}
                  onAsk={(issue) => void ratel.askAgent(`Fix the agent health issue "${issue}".`)}
                />
              ) : unit.block.kind === "dashboard" ? (
                <DashboardInline
                  block={unit.block}
                  onOpen={() =>
                    canFull
                      ? openFull(unit.index)
                      : unit.block.href && ratel.openInConsole(unit.block.href)
                  }
                  label={canFull ? "Open the dashboard" : "Open in Ratel"}
                />
              ) : (
                <BlockBody block={unit.block} ratel={ratel} />
              )}
            </>
          )}
        </div>
      ))}
    </div>
  );
}

function Card() {
  const ratel = useRatelView();
  const { state } = ratel;
  const [full, setFull] = useState<Full>(null);
  const model = state.result?.view as { title: string | null; blocks: ShownBlock[] } | undefined;
  const inputBlocks =
    (state.input?.blocks as { kind?: string; chart?: string }[] | undefined) ?? [];
  const title = model?.title ?? (state.input?.title as string | undefined) ?? null;
  const fullscreen = ratel.displayMode === "fullscreen" && full !== null;

  // Back inline when the host leaves fullscreen (its own close button).
  useEffect(() => {
    if (ratel.displayMode !== "fullscreen") setFull(null);
  }, [ratel.displayMode]);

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
    // A host that keeps the card inline (Claude Code offers inline only) leaves it as it is: no
    // link opens in its place, which the host would ask about.
    const mode = await ratel.requestDisplayMode("fullscreen");
    if (mode !== "fullscreen") setFull(null);
  };

  const footer = useMemo(() => (model?.blocks ?? []).map(footerOf), [model]);

  if (state.status === "error" && state.error) {
    return (
      <p className="m-0 px-3.5 py-2 text-xs text-fg-subtle">
        Ratel could not draw this card: {state.error.message}
      </p>
    );
  }

  if (fullscreen && model) {
    const block = typeof full === "number" ? model.blocks[full] : null;
    return (
      <main className="@container min-h-[var(--host-height,100vh)] bg-app px-5 py-4 text-sm text-fg antialiased">
        {block?.kind === "dashboard" ? (
          <>
            <div className="-mt-1 mb-1 flex justify-end">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void ratel.requestDisplayMode("inline")}
              >
                Close
              </Button>
            </div>
            <Dashboard
              result={{ view: block.console } as unknown as ToolSuccess}
              openInConsole={ratel.openInConsole}
            />
          </>
        ) : block?.kind === "run" ? (
          <>
            <FullHeader title={block.title} href={block.href} ratel={ratel} />
            <Run block={block} titled={false} />
            <div className="mt-4">
              <Waterfall block={block} />
            </div>
          </>
        ) : (
          <>
            <FullHeader
              title={title ?? "Ratel"}
              href={footer.length === 1 ? footer[0].href : undefined}
              ratel={ratel}
            />
            <Blocks blocks={model.blocks} ratel={ratel} />
          </>
        )}
      </main>
    );
  }

  // Under the budget with its footer; under it without; else stopped at it.
  const fits = natural + FOOTER_PX <= INLINE_BUDGET;
  const clipped = model !== undefined && natural > INLINE_BUDGET;
  const sources = footer
    .map((entry) => entry.source)
    .filter(Boolean)
    .join(" · ");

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
        <div ref={body} className="px-3.5 pt-3 pb-2.5">
          {title ? <div className="mb-2 text-sm font-semibold text-fg">{title}</div> : null}
          {!model ? (
            <Skeleton blocks={inputBlocks.length ? inputBlocks : [{ kind: "number" }]} />
          ) : (
            <Blocks
              blocks={model.blocks}
              ratel={ratel}
              openFull={(index) => void openFull(index)}
            />
          )}
        </div>
        {clipped && !atEnd ? (
          <div className="pointer-events-none sticky inset-x-0 bottom-0 -mt-10 h-10 bg-gradient-to-t from-app" />
        ) : null}
      </div>
      {model && (fits || clipped) ? (
        <footer className="flex h-8 items-center justify-between gap-2 border-t border-line pr-1.5 pl-3.5 text-xs text-fg-subtle">
          <span className="min-w-0 truncate">{sources}</span>
          {clipped && ratel.displayModes.includes("fullscreen") ? (
            <Button
              variant="ghost"
              size="sm"
              className="shrink-0"
              onClick={() => void openFull("all")}
            >
              Show all
            </Button>
          ) : footer.length === 1 && footer[0].href ? (
            <Button
              variant="ghost"
              size="sm"
              className="shrink-0"
              onClick={() => ratel.openInConsole(footer[0].href as string)}
            >
              {footer[0].label}
            </Button>
          ) : null}
        </footer>
      ) : null}
    </main>
  );
}

mountView({ name: "show", bindings: view.bindings }, <Card />);
