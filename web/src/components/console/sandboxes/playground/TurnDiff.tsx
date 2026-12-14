"use client";

import { cn } from "@ratel/design-system/cn";
import { ArrowLeftRight, ChevronRight } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import type { RunRow } from "@/lib/views/sandboxes/page-model";
import { type MetricDiff, traceCompareHref, turnDiff } from "@/lib/views/sandboxes/playground-chat";
import { formatSeconds, formatUsd, LaneMark } from "./chat";

/**
 * How lane B answered one turn next to lane A: one line of what changed (time, cost, tool calls,
 * the answer), which opens to each number and the two sequences of tool calls, and the link to
 * the comparison of the two traces.
 */
export function TurnDiff({ projectId, a, b }: { projectId: string; a: RunRow; b: RunRow }) {
  const [open, setOpen] = useState(false);
  const diff = turnDiff(a, b);
  const href = traceCompareHref(projectId, a, b);
  const changes = diff.metrics.flatMap((metric) => {
    const delta = deltaOf(metric);
    return delta === null || delta === 0 || metric.label.startsWith("Tokens")
      ? []
      : [{ metric, delta }];
  });
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-dashed border-line px-3 py-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <button
          type="button"
          onClick={() => setOpen((current) => !current)}
          aria-expanded={open}
          className="flex items-center gap-1.5 rounded-md pr-1 text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
        >
          <ChevronRight
            aria-hidden
            className={cn(
              "size-3.5 transition-transform duration-150 motion-reduce:transition-none",
              open && "rotate-90",
            )}
          />
          <LaneMark lane={1} /> vs <LaneMark lane={0} />
        </button>
        {changes.map(({ metric, delta }) => (
          <span key={metric.label} className="inline-flex gap-1">
            <span className="text-fg-subtle">{metric.label}</span>
            <span className={cn("font-mono", toneOf(metric, delta))}>
              {formatDelta(metric, delta)}
            </span>
          </span>
        ))}
        <span className={diff.sameOutput ? "text-fg-subtle" : "text-fg-muted"}>
          {diff.sameOutput ? "Same answer" : "Different answers"}
        </span>
        {href ? (
          <Link
            href={href}
            className="ml-auto inline-flex items-center gap-1 text-fg underline decoration-line-strong underline-offset-2 hover:decoration-fg-muted"
          >
            <ArrowLeftRight className="size-3.5" aria-hidden />
            Compare traces
          </Link>
        ) : null}
      </div>
      {open ? (
        <div className="grid gap-4 pb-1 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-fg-subtle">
                <th className="py-1 text-left font-normal">Metric</th>
                <th className="py-1 text-right font-normal">
                  <LaneMark lane={0} />
                </th>
                <th className="py-1 text-right font-normal">
                  <LaneMark lane={1} />
                </th>
                <th className="py-1 text-right font-normal">Change</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {diff.metrics.map((metric) => {
                const delta = deltaOf(metric);
                return (
                  <tr key={metric.label}>
                    <td className="py-1 text-fg-muted">{metric.label}</td>
                    <td className="py-1 text-right font-mono text-fg">
                      {format(metric, metric.a)}
                    </td>
                    <td className="py-1 text-right font-mono text-fg">
                      {format(metric, metric.b)}
                    </td>
                    <td className={cn("py-1 text-right font-mono", toneOf(metric, delta))}>
                      {delta === null ? "—" : formatDelta(metric, delta)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="flex flex-col gap-1.5">
            <h4 className="text-xs text-fg-subtle">Tool calls, in order</h4>
            {diff.tools.length === 0 ? (
              <p className="text-xs text-fg-subtle">Neither lane called a tool.</p>
            ) : (
              <ol className="flex flex-col gap-0.5 font-mono text-xs">
                {diff.tools.map((step, index) => (
                  <li
                    // biome-ignore lint/suspicious/noArrayIndexKey: the aligned sequence of a turn never changes
                    key={index}
                    className="grid grid-cols-[1.5rem_minmax(0,1fr)_minmax(0,1fr)] items-center gap-2"
                  >
                    <span className="text-right text-fg-faint">{index + 1}</span>
                    <span className={step.in === "b" ? "text-fg-faint" : "truncate text-fg"}>
                      {step.in === "b" ? "—" : step.name}
                    </span>
                    <span className={step.in === "a" ? "text-fg-faint" : "truncate text-fg"}>
                      {step.in === "a" ? "—" : step.name}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function deltaOf(metric: MetricDiff): number | null {
  return metric.a === null || metric.b === null ? null : metric.b - metric.a;
}

/** Better in B is success, worse is danger; a metric with no better way stays quiet. */
function toneOf(metric: MetricDiff, delta: number | null): string {
  if (delta === null || delta === 0 || metric.better === null) return "text-fg-muted";
  return delta < 0 ? "text-success" : "text-danger";
}

function format(metric: MetricDiff, value: number | null): string {
  if (value === null) return "—";
  if (metric.unit === "ms") return formatSeconds(value);
  if (metric.unit === "usd") return formatUsd(value);
  return String(value);
}

function formatDelta(metric: MetricDiff, delta: number): string {
  const sign = delta > 0 ? "+" : delta < 0 ? "−" : "±";
  const size = Math.abs(delta);
  const value =
    metric.unit === "ms"
      ? formatSeconds(size)
      : metric.unit === "usd"
        ? formatUsd(size)
        : String(size);
  const ratio =
    metric.unit !== "count" && metric.a
      ? ` (${Math.round(Math.abs(delta / metric.a) * 100)}%)`
      : "";
  return `${sign}${value}${ratio}`;
}
