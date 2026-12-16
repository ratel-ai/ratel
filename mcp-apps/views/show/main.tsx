"use client";

/**
 * PROTOTYPE: the `show` card. Each block draws only what the server resolved
 * (`_meta["sh.ratel/view"].blocks`, web/src/lib/mcp/show/show.ts); the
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
import { Button } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { DataTable } from "@ratel/design-system/data-table";
import { type StatProps, StatRow } from "@ratel/design-system/stat-row";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { KIND_DOT } from "@/components/console/traces/kind";
import { WidgetBody } from "@/components/console/dashboards/WidgetBody";
import type { DashboardRange } from "@/lib/views/dashboards/links";
import type { DashboardFilters, WidgetInput, WidgetResult } from "@/lib/views/dashboards/types";
import type { MetricUnit } from "@/lib/synthesis/metrics/catalog";
import {
  formatCompact,
  formatDay,
  formatDuration,
  formatInteger,
  formatMoney,
  formatPercent,
} from "@/lib/synthesis/traces/v2/format";
import type { ShownBlock } from "@/lib/mcp/show/show";
import { type RatelView, useRatelView } from "../../shell/bridge";
import { mountView } from "../../shell/mount";
import { Dashboard } from "../dashboard/dashboard";
import type { ToolSuccess } from "../../shell/state";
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

function statOf(item: NumberItem, bare?: boolean): StatProps {
  const change =
    item.previous !== undefined && item.previous !== null && item.value !== null && item.previous !== 0
      ? Math.round(((item.value - item.previous) / Math.abs(item.previous)) * 100)
      : null;
  return {
    label: bare ? "" : item.label,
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
function Numbers({ items, bare }: { items: NumberItem[]; bare?: boolean }) {
  const wide = ["", "", "@min-[420px]:grid-cols-2", "@min-[480px]:grid-cols-3", "@min-[560px]:grid-cols-4"][items.length] ?? "";
  return (
    <StatRow
      stats={items.map((item) => statOf(item, bare && items.length === 1))}
      className={cn(items.length === 1 && "grid-cols-1", wide, "@min-[420px]:[&>*:last-child:nth-child(odd)]:col-span-1")}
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
function ConsoleBody({ block, height }: { block: Extract<ShownBlock, { kind: "chart" | "table" }>; height?: number }) {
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

function Line({ values, height, color, max }: { values: (number | null)[]; height: number; color: string; max?: number }) {
  const top = max ?? Math.max(0, ...values.map((value) => value ?? 0));
  const n = Math.max(1, values.length - 1);
  const points = values
    .map((value, index) =>
      value === null ? null : `${(index / n) * 100},${height - (top > 0 ? (value / top) * (height - 2) : 0) - 1}`,
    )
    .filter(Boolean)
    .join(" ");
  return (
    <svg viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" className="block w-full" style={{ height }} aria-hidden>
      <polyline fill="none" stroke={color} strokeWidth={1.5} vectorEffect="non-scaling-stroke" points={points} />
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
        <span className="absolute top-0 left-0 text-xs text-fg-subtle tabular-nums">{fmt(max, block.unit)}</span>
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
                  <Line values={series.values} height={height - 16} color={SERIES_COLORS[index]} max={max} />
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
                transform: index === 0 ? "none" : index === block.buckets.length - 1 ? "translateX(-100%)" : "translateX(-50%)",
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
            return column.unit === "text"
              ? String(cell ?? "–")
              : <span className="tabular-nums">{fmt(cell === null ? null : Number(cell), column.unit)}</span>;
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
const STEP_KIND: Record<string, keyof typeof KIND_DOT> = { llm: "model", model: "model", tool: "tool", search: "search", agent: "agent", decision: "decision" };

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

function Run({ block, onReplay, titled = true }: { block: RunBlock; onReplay?: () => void; titled?: boolean }) {
  return (
    <div>
      <div className={cn("mb-1 flex items-baseline justify-between gap-2", !titled && "hidden")}>
        <div className="min-w-0 truncate text-sm font-medium text-fg">{block.title}</div>
        <div className="shrink-0 text-xs text-fg-subtle">
          {block.startedAt ? new Date(block.startedAt).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }) : ""}
        </div>
      </div>
      <div className="grid grid-cols-4 gap-2">
        <div className="text-xs text-fg-subtle">
          Status<div className={cn("text-sm font-medium capitalize", statusTone(block.status))}>{block.status}</div>
        </div>
        <div className="text-xs text-fg-subtle">
          Duration<div className="text-sm text-fg tabular-nums">{fmt(block.totals.durationMs, "ms")}</div>
        </div>
        <div className="text-xs text-fg-subtle">
          Tokens<div className="text-sm text-fg tabular-nums">{fmt(block.totals.tokens, "tokens")}</div>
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
          Steps, side panel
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
        <div key={index} className="grid h-7 grid-cols-[minmax(0,40%)_minmax(0,1fr)_4rem] items-center gap-3 text-ui">
          <span className="flex min-w-0 items-center gap-2">
            <span className={cn("size-1.5 shrink-0 rounded-full", stepClass(step))} />
            <span className="shrink-0 text-fg-subtle">{STEP_KIND[step.kind] ?? step.kind}</span>
            <span className="truncate text-fg">{step.title}</span>
            {step.failed ? <span className="shrink-0 text-xs text-danger">failed</span> : null}
          </span>
          <span className="relative h-full">
            <span
              className={cn("absolute top-1/2 h-1.5 -translate-y-1/2 rounded-[2px] opacity-80", stepClass(step))}
              style={{
                left: `${(step.offsetMs / end) * 100}%`,
                width: `max(2px, ${(step.durationMs / end) * 100}%)`,
              }}
            />
          </span>
          <span className="text-right text-fg-muted tabular-nums">{fmt(step.durationMs, "ms")}</span>
        </div>
      ))}
      {block.hiddenSteps > 0 ? <div className="text-xs text-fg-subtle">{block.hiddenSteps} more steps in Ratel</div> : null}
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
          {block.score?.change ? ` · ${block.score.change > 0 ? "+" : ""}${block.score.change} pts` : ""}
          <div className="truncate">{block.line}</div>
        </div>
      </div>
      <ul className="mt-2 @min-[520px]:mt-0 @min-[520px]:[&>li:first-child]:border-t-0">
        {block.issues.map((issue, index) => (
          <li key={index} className="flex h-8 items-center justify-between gap-2 border-t border-line text-ui">
            <span className="min-w-0 truncate text-fg">
              {issue.title}
              {issue.about ? <span className="text-fg-subtle"> · {issue.about}</span> : null}
            </span>
            <span className="flex shrink-0 items-center gap-2">
              {issue.points ? <span className="text-fg-subtle tabular-nums">+{issue.points}&nbsp;pts</span> : null}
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

function DashboardInline({ block, onOpen, label = "Open the dashboard" }: { block: DashboardBlock; onOpen: () => void; label?: string }) {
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

function DashboardGrid({ block }: { block: DashboardBlock }) {
  return (
    <div className="grid grid-cols-12 gap-3" style={{ gridAutoRows: "28px" }}>
      {block.widgets.map((widget, index) => (
        <section
          key={index}
          className="min-w-0 overflow-hidden rounded-lg border border-line bg-raised p-3"
          style={{
            gridColumn: `${widget.layout.x + 1} / span ${widget.layout.w}`,
            gridRow: `${widget.layout.y + 1} / span ${widget.layout.h}`,
          }}
        >
          <BlockTitle>{widget.name}</BlockTitle>
          <BlockBody block={widget.block as ShownBlock} inGrid />
        </section>
      ))}
    </div>
  );
}

function BlockBody({ block, inGrid, ratel, onFull }: { block: ShownBlock | { kind: "text"; title: string; text: string }; inGrid?: boolean; ratel?: RatelView; onFull?: (index: number) => void }) {
  switch (block.kind) {
    case "number":
      return <Numbers items={block.items} bare={inGrid} />;
    case "chart":
      if (block.chart !== "spark" && block.console) return <ConsoleBody block={block} height={inGrid ? undefined : 150} />;
      return <Chart block={block} height={inGrid ? 140 : block.chart === "spark" ? 36 : 120} />;
    case "table":
      if (block.console) return <ConsoleBody block={block} />;
      return <Table block={block} onMore={() => block.href && ratel?.openInConsole(block.href)} />;
    case "text":
      return <p className="m-0 text-xs text-fg-muted">{block.text}</p>;
    default:
      return null;
  }
}

// ------------------------------------------------------------------ card

/** Inline height of each block's skeleton, from its kind alone (the arguments arrive before the data). */
const SKELETON: Record<string, number> = { number: 52, chart: 140, table: 150, run: 104, health: 150, dashboard: 110 };

function Skeleton({ blocks }: { blocks: { kind?: string; chart?: string }[] }) {
  return (
    <div className="flex flex-col gap-3" aria-busy="true">
      {blocks.map((block, index) => (
        <div
          key={index}
          className="animate-pulse rounded-md bg-[var(--ds-hover)]"
          style={{ height: block.kind === "chart" && block.chart === "spark" ? 36 : (SKELETON[block.kind ?? ""] ?? 60) }}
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

type Full = number | "all" | "stage" | null;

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

type Unit2 = { kind: "stats"; items: NumberItem[]; title: string | null } | { kind: "block"; block: ShownBlock; index: number };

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
      units.push({ kind: "stats", items: [...items], title: block.kind === "number" && items.length > 1 ? block.title : null });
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
  expanded,
}: {
  blocks: ShownBlock[];
  ratel: RatelView;
  openFull?: (index: number) => void;
  /** With room (a side panel): a run shows its steps. */
  expanded?: boolean;
}) {
  const canFull = openFull && ratel.displayModes.includes("fullscreen");
  const units = unitsOf(blocks);
  // A lone stat or a health block reads well at half the card's width: two of them share a row.
  const narrow = (unit: Unit2) =>
    (unit.kind === "stats" && unit.items.length === 1) || (unit.kind === "block" && unit.block.kind === "health");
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
              {(unit.block.kind === "chart" && unit.block.chart !== "spark") || unit.block.kind === "table" ? (
                <BlockTitle>{unit.block.title}</BlockTitle>
              ) : null}
              {unit.block.kind === "run" && expanded ? (
                <>
                  <Run block={unit.block} />
                  <div className="mt-3">
                    <Waterfall block={unit.block} />
                  </div>
                </>
              ) : unit.block.kind === "run" ? (
                <Run block={unit.block} onReplay={canFull ? () => openFull(unit.index) : undefined} />
              ) : unit.block.kind === "health" ? (
                <Health block={unit.block} onAsk={(issue) => void ratel.askAgent(`Fix the agent health issue "${issue}".`)} />
              ) : unit.block.kind === "dashboard" ? (
                canFull ? (
                  <DashboardInline block={unit.block} onOpen={() => openFull(unit.index)} />
                ) : unit.block.href ? (
                  <DashboardInline
                    block={unit.block}
                    label="Open in Ratel"
                    onOpen={() => ratel.openInConsole((unit.block as DashboardBlock).href)}
                  />
                ) : (
                  <DashboardInline block={unit.block} onOpen={() => undefined} />
                )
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

// ------------------------------------------------------------------ stage

interface StageRef {
  id: string;
  version: number;
  updatedAt: string;
}
interface ShowModel {
  title: string | null;
  blocks: ShownBlock[];
  stage?: StageRef;
  openStage?: boolean;
}

const STAGE_POLL_MS = 1500;
/** Taller than the inline budget plus the host's chrome. */
const EXPANDED_PX = 420;

/** A swap the eye can follow: the new content rises 4 px as it fades in; opacity alone with reduced motion. */
const STAGE_STYLE = `@keyframes ratel-stage-in{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion: reduce){@keyframes ratel-stage-in{from{opacity:0}to{opacity:1}}}`;

function stageContext(stage: StageRef, title: string | null): string {
  return `The live Ratel card, stage ${stage.id}${title ? `, shows "${title}"` : ""}. To change what it shows, call stage_set with stageId "${stage.id}"; do not call show for it.`;
}

/**
 * A frame taller than any inline card: the host's own expanded panel (Claude's ⤢), which still
 * says inline. An inline card reports at most the budget, so its frame never gets this tall.
 */
function useTallFrame(): boolean {
  const [tall, setTall] = useState(() => typeof window !== "undefined" && window.innerHeight > EXPANDED_PX);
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
    return only.console ? (
      <Dashboard result={{ view: only.console } as unknown as ToolSuccess} openInConsole={ratel.openInConsole} />
    ) : (
      <DashboardGrid block={only} />
    );
  return <Blocks blocks={blocks} ratel={ratel} expanded />;
}

function Stage({ model, ratel, status }: { model: ShowModel & { stage: StageRef }; ratel: RatelView; status: PollStatus }) {
  const footer = model.blocks.map(footerOf);
  const href = footer.length === 1 ? footer[0].href : undefined;
  const at = new Date(model.stage.updatedAt);
  // A dashboard draws its own header, with its name and its way to Ratel.
  const ownHeader = model.blocks.length === 1 && model.blocks[0].kind === "dashboard" && model.blocks[0].console !== undefined;
  return (
    <main className="@container min-h-[var(--host-height,100vh)] bg-app px-5 py-4 text-sm text-fg antialiased">
      <style>{STAGE_STYLE}</style>
      <header className="mb-4 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 key={`t${model.stage.version}`} hidden={ownHeader} className="m-0 truncate text-base font-semibold tracking-tight text-fg" style={{ animation: "ratel-stage-in 200ms cubic-bezier(0.2, 0.7, 0.2, 1)" }}>
            {model.title ?? "Ratel"}
          </h1>
          <div className="mt-0.5 text-xs text-fg-subtle tabular-nums">
            Live · {model.stage.id} · updated {Number.isNaN(at.getTime()) ? "" : at.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
          </div>
          <PollLine status={status} ratel={ratel} />
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {href && !ownHeader ? (
            <Button variant="ghost" size="sm" onClick={() => ratel.openInConsole(href)}>
              Open in Ratel
            </Button>
          ) : null}
          {ratel.displayMode === "fullscreen" ? (
            <Button variant="ghost" size="sm" onClick={() => void ratel.requestDisplayMode("inline")}>
              Close
            </Button>
          ) : null}
        </div>
      </header>
      <div key={model.stage.version} style={{ animation: "ratel-stage-in 240ms cubic-bezier(0.2, 0.7, 0.2, 1)" }}>
        <StageBlocks blocks={model.blocks} ratel={ratel} />
      </div>
      <footer className="mt-4 border-t border-line pt-2 text-xs text-fg-subtle">
        {footer.map((entry) => entry.source).filter(Boolean).join(" · ")}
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
  const [status, setStatus] = useState<PollStatus>({ polling: false, calls: 0, last: "no stage_get yet" });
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
        setStatus((current) => ({ ...current, polling: false, last: `paused: document ${document.visibilityState}` }));
        return;
      }
      setStatus((current) => ({ ...current, polling: true }));
      calls += 1;
      const at = new Date().toLocaleTimeString("en-US", { hour12: false });
      const where = `${mode.current} ${window.innerWidth}x${window.innerHeight}`;
      let answer: Awaited<ReturnType<typeof callTool>>;
      try {
        answer = await callTool("stage_get", { stageId: id, since: version.current, view: where });
      } catch (cause) {
        answer = { ok: false, error: { code: "threw", message: cause instanceof Error ? cause.message : String(cause) } };
      }
      if (stopped) return;
      const next = answer.ok ? (answer.value.view as ShowModel | undefined) : undefined;
      const data = answer.ok ? (answer.value.data as { version?: number; changed?: boolean } | null) : null;
      setStatus({
        polling: true,
        calls,
        last: answer.ok
          ? `stage_get #${calls} ok v${data?.version ?? "?"}${data?.changed ? " changed" : ""} at ${at}`
          : `stage_get #${calls} failed at ${at}: ${answer.error.code} ${answer.error.message}`.slice(0, 160),
      });
      if (next?.stage && next.stage.version > version.current) {
        version.current = next.stage.version;
        changed.current(next);
      }
      timer = setTimeout(() => void tick(), STAGE_POLL_MS);
    };
    const wake = () => {
      if (document.visibilityState === "visible" && timer === null) void tick();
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

/** PROTOTYPE (diagnostics): one quiet line, display mode, frame size, poll and the last stage_get. */
function PollLine({ status, ratel }: { status: PollStatus; ratel: RatelView }) {
  return (
    <div className="mt-0.5 truncate font-mono text-[10.5px] text-fg-subtle" title={status.last}>
      {ratel.displayMode} ({ratel.displayModes.join("/")}) · {typeof window === "undefined" ? "" : `${window.innerWidth}×${window.innerHeight}`} ·{" "}
      {status.polling ? "polling" : "not polling"} · {status.last}
    </div>
  );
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
  const inputBlocks = (state.input?.blocks as { kind?: string; chart?: string }[] | undefined) ?? [];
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
  const staged = stage !== undefined && ((full === "stage" && ratel.displayMode === "fullscreen") || (isLive && tall));
  // Refused fullscreen: a quiet hint where the button was, never a link out.
  const [hint, setHint] = useState<string | null>(null);
  const poll = useStagePoll(ratel, stage, isLive, (next) => {
    setLive(next);
    // The model's view of the panel follows it, so a later turn names what is on it now.
    if (next.stage) void ratel.setContext(stageContext(next.stage, next.title), { stageId: next.stage.id });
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
      setHint("Expand the card with ⤢ to see it all.");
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
    else void ratel.setContext(stageContext(result.stage, result.title ?? null), { stageId: result.stage.id });
  }, [result, ratel.app, ratel.displayModes]);

  const footer = useMemo(() => (model?.blocks ?? []).map(footerOf), [model]);

  if (state.status === "error" && state.error) {
    return <p className="m-0 px-3.5 py-2 text-xs text-fg-subtle">Ratel could not draw this card: {state.error.message}</p>;
  }

  if (staged && model?.stage) return <Stage model={model as ShowModel & { stage: StageRef }} ratel={ratel} status={poll} />;

  if (fullscreen && model) {
    const block = typeof full === "number" ? model.blocks[full] : null;
    return (
      <main className="@container min-h-[var(--host-height,100vh)] bg-app px-5 py-4 text-sm text-fg antialiased">
        {block?.kind === "dashboard" && block.console ? (
          <>
            <div className="-mt-1 mb-1 flex justify-end">
              <Button variant="ghost" size="sm" onClick={() => void ratel.requestDisplayMode("inline")}>
                Close
              </Button>
            </div>
            <Dashboard
              result={{ view: block.console } as unknown as ToolSuccess}
              openInConsole={ratel.openInConsole}
            />
          </>
        ) : block?.kind === "dashboard" ? (
          <>
            <FullHeader title={block.name} href={block.href} ratel={ratel} />
            <DashboardGrid block={block} />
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
            <FullHeader title={title ?? "Ratel"} href={footer.length === 1 ? footer[0].href : undefined} ratel={ratel} />
            <Blocks blocks={model.blocks} ratel={ratel} />
          </>
        )}
      </main>
    );
  }

  // Under the budget with its footer; under it without; else stopped at it.
  const fits = natural + FOOTER_PX <= INLINE_BUDGET;
  const clipped = model !== undefined && natural > INLINE_BUDGET;
  const sources = footer.map((entry) => entry.source).filter(Boolean).join(" · ");

  return (
    <main className="@container bg-app text-sm text-fg antialiased">
      <div
        className={cn("relative", clipped ? "overflow-y-auto overscroll-contain" : "overflow-hidden")}
        style={clipped ? { maxHeight: INLINE_BUDGET - FOOTER_PX } : undefined}
        onScroll={(event) => {
          const node = event.currentTarget;
          setAtEnd(node.scrollTop + node.clientHeight >= node.scrollHeight - 4);
        }}
      >
        <div ref={body} className="px-3.5 pt-3 pb-2.5">
          {isLive ? <style>{STAGE_STYLE}</style> : null}
          {title ? (
            <div key={`t${stage?.version ?? 0}`} className="mb-2 flex items-baseline justify-between gap-2" style={isLive ? { animation: "ratel-stage-in 200ms cubic-bezier(0.2, 0.7, 0.2, 1)" } : undefined}>
              <span className="min-w-0 truncate text-sm font-semibold text-fg">{title}</span>
              {isLive && stage ? <span className="shrink-0 text-xs text-fg-subtle tabular-nums">Live · {stage.id}</span> : null}
            </div>
          ) : null}
          {isLive ? <PollLine status={poll} ratel={ratel} /> : null}
          {!model ? (
            <Skeleton blocks={inputBlocks.length ? inputBlocks : [{ kind: "number" }]} />
          ) : (
            <div key={stage?.version ?? 0} style={isLive ? { animation: "ratel-stage-in 240ms cubic-bezier(0.2, 0.7, 0.2, 1)" } : undefined}>
              <Blocks blocks={model.blocks} ratel={ratel} openFull={(index) => void openFull(index)} />
            </div>
          )}
        </div>
        {clipped && !atEnd ? <div className="pointer-events-none sticky inset-x-0 bottom-0 -mt-10 h-10 bg-gradient-to-t from-app" /> : null}
      </div>
      {model && (fits || clipped) ? (
        <footer className="flex h-8 items-center justify-between gap-2 border-t border-line pr-1.5 pl-3.5 text-xs text-fg-subtle">
          <span className="min-w-0 truncate">{hint ?? sources}</span>
          {stage && ratel.displayModes.includes("fullscreen") ? (
            <Button variant="ghost" size="sm" className="shrink-0" onClick={() => void openFull("stage")}>
              {clipped ? "Show all, side panel" : "Side panel"}
            </Button>
          ) : clipped && ratel.displayModes.includes("fullscreen") ? (
            <Button variant="ghost" size="sm" className="shrink-0" onClick={() => void openFull("all")}>
              Show all
            </Button>
          ) : footer.length === 1 && footer[0].href ? (
            <Button variant="ghost" size="sm" className="shrink-0" onClick={() => ratel.openInConsole(footer[0].href as string)}>
              {footer[0].label}
            </Button>
          ) : null}
        </footer>
      ) : null}
    </main>
  );
}

mountView({ name: "show", bindings: view.bindings }, <Card />);
