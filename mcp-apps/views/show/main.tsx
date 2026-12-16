"use client";

/**
 * PROTOTYPE: the `show` card. Each block draws only what the server resolved
 * (`_meta["sh.ratel/view"].blocks`, web/src/lib/mcp/show/show.ts); the
 * arguments arrive first (tool-input), so the skeleton already has each block's
 * height. The card never scrolls inside: the shell reports its height
 * (size-changed) and the host follows. The dashboard and the run open full
 * screen only on a click.
 */
import { cn } from "@ratel/design-system/cn";
import { type ReactNode, useEffect, useMemo, useState } from "react";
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
  return <div className="mb-1.5 text-xs font-medium text-fg-muted">{children}</div>;
}

type NumberItem = Extract<ShownBlock, { kind: "number" }>["items"][number];

function Figure({ item, big, bare }: { item: NumberItem; big?: boolean; bare?: boolean }) {
  const change =
    item.previous !== undefined && item.previous !== null && item.value !== null && item.previous !== 0
      ? (item.value - item.previous) / Math.abs(item.previous)
      : null;
  return (
    <div className="min-w-0">
      {bare ? null : <div className="truncate text-xs text-fg-muted">{item.label}</div>}
      <div className={cn("font-mono tabular-nums text-fg", big ? "text-2xl leading-8" : "text-lg leading-6")}>
        {fmt(item.value, item.unit)}
      </div>
      {change !== null ? (
        <div className="text-xs text-fg-subtle tabular-nums">
          {change >= 0 ? "↗" : "↘"} {Math.abs(Math.round(change * 100))}% on the window before
        </div>
      ) : null}
    </div>
  );
}

function Numbers({ items, bare }: { items: NumberItem[]; bare?: boolean }) {
  return (
    <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))" }}>
      {items.map((item, index) => (
        <Figure key={index} item={item} big={items.length === 1} bare={bare && items.length === 1} />
      ))}
    </div>
  );
}

const SERIES_COLORS = ["var(--ds-fg-muted)", "var(--ds-accent)", "var(--ds-info)"];

type ChartBlock = Extract<ShownBlock, { kind: "chart" }>;

function Spark({ block }: { block: ChartBlock }) {
  const values = block.series[0]?.values ?? [];
  const last = [...values].reverse().find((value) => value !== null) ?? null;
  return (
    <div className="flex items-center gap-3">
      <div className="min-w-0 flex-1">
        <Line values={values} height={36} color={SERIES_COLORS[0]} />
      </div>
      <div className="shrink-0 font-mono text-lg tabular-nums text-fg">{fmt(last, block.unit)}</div>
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
        <span className="absolute top-0 left-0 text-[11px] text-fg-subtle tabular-nums">{fmt(max, block.unit)}</span>
        {block.chart === "bar" ? (
          <div className="flex items-end gap-px pt-4" style={{ height }}>
            {(block.series[0]?.values ?? []).map((value, index) => (
              <span
                key={index}
                className="block flex-1 rounded-t-[3px] bg-fg-faint"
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
        <div className="relative mt-1 h-4 text-[11px] text-fg-subtle">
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
  return (
    <div>
      <table className="w-full border-collapse text-xs">
        <thead>
          <tr>
            {block.columns.map((column, index) => (
              <th
                key={index}
                className={cn(
                  "border-b border-line py-1 pr-2 font-medium text-fg-muted",
                  column.unit === "text" ? "text-left" : "text-right",
                )}
              >
                {column.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {block.rows.map((row, at) => (
            <tr key={at}>
              {row.map((cell, index) => {
                const unit = block.columns[index]?.unit ?? "text";
                return (
                  <td
                    key={index}
                    className={cn(
                      "max-w-[16rem] truncate border-b border-line py-1 pr-2 last:pr-0",
                      unit === "text" ? "text-left text-fg" : "text-right font-mono tabular-nums text-fg",
                      at === block.rows.length - 1 && "border-b-0",
                    )}
                  >
                    {unit === "text" ? String(cell ?? "–") : fmt(cell === null ? null : Number(cell), unit)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {block.more > 0 ? (
        <button type="button" className="mt-1 text-xs text-fg-muted hover:text-fg" onClick={onMore}>
          {block.more} more in Ratel ↗
        </button>
      ) : null}
    </div>
  );
}

type RunBlock = Extract<ShownBlock, { kind: "run" }>;

const STEP_COLOR: Record<string, string> = {
  llm: "var(--ds-success)",
  model: "var(--ds-success)",
  tool: "var(--ds-fg-faint)",
  search: "var(--ds-info)",
};

function stepColor(step: RunBlock["steps"][number]): string {
  if (step.failed) return "var(--ds-danger)";
  return STEP_COLOR[step.kind] ?? "var(--ds-fg-subtle)";
}

function Strip({ steps }: { steps: RunBlock["steps"] }) {
  const end = Math.max(1, ...steps.map((step) => step.offsetMs + step.durationMs));
  return (
    <div className="relative h-3.5 overflow-hidden rounded-[3px] bg-[var(--ds-hover)]" aria-hidden>
      {steps.map((step, index) => (
        <span
          key={index}
          className="absolute inset-y-0 rounded-[2px]"
          style={{
            left: `${(step.offsetMs / end) * 100}%`,
            width: `max(2px, ${(step.durationMs / end) * 100}%)`,
            background: stepColor(step),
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

function Run({ block, onReplay }: { block: RunBlock; onReplay?: () => void }) {
  return (
    <div>
      <div className="mb-1 flex items-baseline justify-between gap-2">
        <div className="min-w-0 truncate text-sm font-medium text-fg">{block.title}</div>
        <div className="shrink-0 text-xs text-fg-subtle">
          {block.startedAt ? new Date(block.startedAt).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }) : ""}
        </div>
      </div>
      <div className="grid grid-cols-4 gap-2">
        <div className="text-xs text-fg-muted">
          Status<div className={cn("text-sm font-medium capitalize", statusTone(block.status))}>{block.status}</div>
        </div>
        <div className="text-xs text-fg-muted">
          Duration<div className="font-mono text-sm text-fg tabular-nums">{fmt(block.totals.durationMs, "ms")}</div>
        </div>
        <div className="text-xs text-fg-muted">
          Tokens<div className="font-mono text-sm text-fg tabular-nums">{fmt(block.totals.tokens, "tokens")}</div>
        </div>
        <div className="text-xs text-fg-muted">
          Cost<div className="font-mono text-sm text-fg tabular-nums">{fmt(block.totals.costUsd, "usd")}</div>
        </div>
      </div>
      <div className="mt-2">
        <Strip steps={block.steps} />
      </div>
      {block.error ? <div className="mt-1 truncate text-xs text-danger">{block.error}</div> : null}
      {onReplay ? (
        <button
          type="button"
          onClick={onReplay}
          className="mt-2 rounded-md bg-fg px-2.5 py-1 text-xs font-medium text-app hover:opacity-90"
        >
          ▶ Steps, full screen
        </button>
      ) : null}
    </div>
  );
}

function Waterfall({ block }: { block: RunBlock }) {
  const end = Math.max(1, ...block.steps.map((step) => step.offsetMs + step.durationMs));
  return (
    <div className="flex flex-col gap-1">
      {block.steps.map((step, index) => (
        <div key={index} className="grid grid-cols-[minmax(0,14rem)_minmax(0,1fr)_4.5rem] items-center gap-2 text-xs">
          <span className={cn("truncate", step.failed ? "text-danger" : "text-fg")}>
            <span className="text-fg-subtle">{step.kind} · </span>
            {step.title}
          </span>
          <span className="relative h-3">
            <span
              className="absolute inset-y-0 rounded-[2px]"
              style={{
                left: `${(step.offsetMs / end) * 100}%`,
                width: `max(2px, ${(step.durationMs / end) * 100}%)`,
                background: stepColor(step),
              }}
            />
          </span>
          <span className="text-right font-mono text-fg-muted tabular-nums">{fmt(step.durationMs, "ms")}</span>
        </div>
      ))}
      {block.hiddenSteps > 0 ? <div className="text-xs text-fg-subtle">{block.hiddenSteps} more steps in Ratel</div> : null}
    </div>
  );
}

type HealthBlock = Extract<ShownBlock, { kind: "health" }>;

function Health({ block, onAsk }: { block: HealthBlock; onAsk: (title: string) => void }) {
  return (
    <div>
      <div className="flex items-baseline gap-3">
        <div className="font-mono text-2xl leading-8 text-fg tabular-nums">{block.score ? block.score.value : "–"}</div>
        <div className="min-w-0 text-xs text-fg-muted">
          <span className="capitalize">{block.score?.band ?? "No score yet"}</span>
          {block.score?.change ? ` · ${block.score.change > 0 ? "+" : ""}${block.score.change} pts` : ""}
          <div className="truncate">{block.line}</div>
        </div>
      </div>
      <ul className="mt-2">
        {block.issues.map((issue, index) => (
          <li key={index} className="flex items-center justify-between gap-2 border-t border-line py-1.5 text-xs">
            <span className="min-w-0 truncate text-fg">
              {issue.title}
              {issue.about ? <span className="text-fg-subtle"> · {issue.about}</span> : null}
            </span>
            <span className="flex shrink-0 items-center gap-2">
              {issue.points ? <span className="font-mono text-success tabular-nums">+{issue.points} pts</span> : null}
              <button type="button" className="text-fg-muted hover:text-fg" onClick={() => onAsk(issue.title)}>
                Ask to fix
              </button>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

type DashboardBlock = Extract<ShownBlock, { kind: "dashboard" }>;

function DashboardInline({ block, onOpen }: { block: DashboardBlock; onOpen: () => void }) {
  return (
    <div>
      <div className="mb-2 text-sm">
        <span className="font-medium text-fg">{block.name}</span>
        <span className="text-xs text-fg-subtle"> · {block.widgetCount} widgets</span>
      </div>
      {block.first.length ? <Numbers items={block.first} /> : null}
      <button
        type="button"
        onClick={onOpen}
        className="mt-3 rounded-md bg-fg px-2.5 py-1 text-xs font-medium text-app hover:opacity-90"
      >
        Open the dashboard
      </button>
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
      return <Chart block={block} height={inGrid ? 140 : block.chart === "spark" ? 36 : 120} />;
    case "table":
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
      return { source: block.source, href: block.href, label: "Open in Ratel ↗" };
    case "dashboard":
      return { source: block.source, href: block.href, label: "Open in Ratel ↗" };
    case "health":
      return { source: block.source, href: block.href, label: "Agent health ↗" };
    default:
      return { source: block.source, href: block.href, label: "Open in Explore ↗" };
  }
}

function Card() {
  const ratel = useRatelView();
  const { state } = ratel;
  const [full, setFull] = useState<number | null>(null);
  const model = state.result?.view as { title: string | null; blocks: ShownBlock[] } | undefined;
  const inputBlocks = (state.input?.blocks as { kind?: string; chart?: string }[] | undefined) ?? [];
  const title = model?.title ?? (state.input?.title as string | undefined) ?? null;
  const fullscreen = ratel.displayMode === "fullscreen" && full !== null;

  // Back inline when the host leaves fullscreen (its own close button).
  useEffect(() => {
    if (ratel.displayMode !== "fullscreen") setFull(null);
  }, [ratel.displayMode]);

  const openFull = async (index: number) => {
    setFull(index);
    const mode = await ratel.requestDisplayMode("fullscreen");
    if (mode !== "fullscreen") {
      setFull(null);
      const block = model?.blocks[index];
      if (block && "href" in block && block.href) ratel.openInConsole(block.href);
    }
  };

  const footer = useMemo(() => (model?.blocks ?? []).map(footerOf), [model]);

  if (state.status === "error" && state.error) {
    return <p className="m-0 px-3.5 py-2 text-xs text-fg-subtle">Ratel could not draw this card: {state.error.message}</p>;
  }

  if (fullscreen && model) {
    const block = model.blocks[full];
    return (
      <main className="min-h-[var(--host-height,100vh)] bg-app px-6 py-5 text-sm text-fg antialiased">
        <div className="mb-4 flex items-center justify-between gap-3">
          <div className="text-base font-medium">{block.kind === "dashboard" ? block.name : block.kind === "run" ? block.title : title}</div>
          <div className="flex gap-3 text-xs">
            {"href" in block && block.href ? (
              <button type="button" className="text-fg-muted hover:text-fg" onClick={() => ratel.openInConsole(block.href as string)}>
                Open in Ratel ↗
              </button>
            ) : null}
            <button type="button" className="text-fg-muted hover:text-fg" onClick={() => void ratel.requestDisplayMode("inline")}>
              Close
            </button>
          </div>
        </div>
        {block.kind === "dashboard" ? <DashboardGrid block={block} /> : null}
        {block.kind === "run" ? (
          <>
            <Run block={block} />
            <div className="mt-4">
              <Waterfall block={block} />
            </div>
          </>
        ) : null}
      </main>
    );
  }

  return (
    <main className="bg-app text-sm text-fg antialiased">
      <div className="px-3.5 pt-3 pb-2.5">
        {title ? <div className="mb-2 text-sm font-medium text-fg">{title}</div> : null}
        {!model ? (
          <Skeleton blocks={inputBlocks.length ? inputBlocks : [{ kind: "number" }]} />
        ) : (
          <div className="flex flex-col gap-3">
            {model.blocks.map((block, index) => (
              <div key={index} className={cn(index > 0 && "border-t border-line pt-3")}>
                {block.kind === "number" || block.kind === "chart" || block.kind === "table" ? (
                  block.kind === "number" && block.items.length === 1 ? null : <BlockTitle>{block.title}</BlockTitle>
                ) : null}
                {block.kind === "run" ? (
                  <Run block={block} onReplay={ratel.displayModes.includes("fullscreen") ? () => void openFull(index) : undefined} />
                ) : block.kind === "health" ? (
                  <Health block={block} onAsk={(issue) => void ratel.askAgent(`Fix the agent health issue "${issue}".`)} />
                ) : block.kind === "dashboard" ? (
                  <DashboardInline block={block} onOpen={() => void openFull(index)} />
                ) : (
                  <BlockBody block={block} ratel={ratel} />
                )}
              </div>
            ))}
          </div>
        )}
      </div>
      {model ? (
        <footer className="flex items-center justify-between gap-2 border-t border-line px-3.5 py-1.5 text-[11px] text-fg-subtle">
          <span className="truncate">{footer.map((entry) => entry.source).filter(Boolean).join(" · ")}</span>
          {footer.length === 1 && footer[0].href ? (
            <button type="button" className="shrink-0 text-fg-muted hover:text-fg" onClick={() => ratel.openInConsole(footer[0].href as string)}>
              {footer[0].label}
            </button>
          ) : null}
        </footer>
      ) : null}
    </main>
  );
}

mountView({ name: "show", bindings: view.bindings }, <Card />);
