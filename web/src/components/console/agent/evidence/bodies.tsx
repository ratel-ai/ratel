"use client";

import { cn } from "@ratel/design-system/cn";
import { Check, CircleAlert } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { MetricChart } from "@/components/console/dashboards/MetricChart";
import { WidgetBody } from "@/components/console/dashboards/WidgetBody";
import { Trend } from "@/components/console/health/primitives/Sparkline";
import { KIND_DOT } from "@/components/console/traces/kind";
import { niceCeil } from "@/lib/platform/chart";
import { getMetric } from "@/lib/synthesis/metrics/catalog";
import { formatDuration, formatMoney } from "@/lib/synthesis/traces/v2/format";
import {
  bucketName,
  chartModel,
  formatMetric,
  isEmptyResult,
} from "@/lib/views/dashboards/chart-model";
import { rangeWindow } from "@/lib/views/dashboards/links";
import { formAsMetric } from "@/lib/views/dashboards/sql-chart";
import { aggregationLabel } from "@/lib/views/dashboards/widget";
import type { CardEvidenceData, EvidenceRun, EvidenceStep } from "@/lib/views/home/card-evidence";
import { traceHref } from "@/lib/views/scorers/paths";
import { ChangedLines, EVIDENCE_HEIGHT, PreviewLine } from "./parts";

/**
 * The evidence that is read from the project, as a card draws it: one clear picture on the card's
 * own surface, with no frame around it. Each body has the height of its skeleton
 * (`EVIDENCE_HEIGHT`), so nothing moves when it lands.
 */

const RUNS_SHOWN = 5;

type Data<K extends CardEvidenceData["kind"]> = Extract<CardEvidenceData, { kind: K }>;

export function EvidenceBody({ projectId, data }: { projectId: string; data: CardEvidenceData }) {
  switch (data.kind) {
    case "chart":
      return <ChartBody projectId={projectId} data={data} />;
    case "alert":
      return <AlertBody data={data} />;
    case "run":
      return <RunBody data={data} />;
    case "runs":
      return <RunsBody projectId={projectId} runs={data.runs} />;
    case "eval":
      return <EvalBody data={data} />;
    case "fix":
      return <ChangedLines change={data} />;
  }
}

/** The same evidence as one small line, for a card in one column: a label, a figure, a picture. */
export function EvidencePreview({ data }: { data: CardEvidenceData }) {
  switch (data.kind) {
    case "chart": {
      const values = trendOf(data);
      return (
        <PreviewLine label={data.widget.title || "Last 7 days"} wide>
          {values ? (
            <Trend
              data={values}
              // From zero, and a day with no reading is a gap: never a zero.
              domain={{ min: 0, max: Math.max(...values.map((value) => value ?? 0)) }}
              accent="var(--ds-chart-1)"
              height={32}
            />
          ) : (
            <p className="text-ui text-fg-muted">Open it to see the numbers.</p>
          )}
        </PreviewLine>
      );
    }
    case "alert":
      return <PreviewLine label="The rule" text={data.rule} />;
    case "run":
      return (
        <PreviewLine label="The run" figure={formatDuration(data.run.durationMs)}>
          <div aria-hidden className="flex flex-col gap-1">
            {data.steps.slice(0, 4).map((step) => (
              <Bar key={step.id} step={step} className="h-1.5" />
            ))}
          </div>
        </PreviewLine>
      );
    case "runs": {
      const failed = data.runs.filter((run) => run.failed).length;
      return (
        <PreviewLine
          label={failed > 0 ? `${failed} of them failed` : "None of them failed"}
          figure={`${data.runs.length} ${data.runs.length === 1 ? "run" : "runs"}`}
        />
      );
    }
    case "eval":
      return (
        <PreviewLine
          label="Cases passed"
          figure={
            <>
              {data.counts.pass}
              <Total>{totalOf(data)}</Total>
            </>
          }
        />
      );
    case "fix":
      return (
        <PreviewLine
          label={data.title}
          text={data.lines?.find(({ type }) => type === "add")?.text ?? data.changes[0] ?? ""}
        />
      );
  }
}

/** The project's own chart, under the figure of its latest day when it has one line. */
function ChartBody({ projectId, data }: { projectId: string; data: Data<"chart"> }) {
  const latest = latestOf(data);
  return (
    <div className={cn("flex flex-col gap-3 [&_.bg-app]:bg-raised", EVIDENCE_HEIGHT)}>
      {latest ? (
        <p className="flex shrink-0 items-baseline gap-3">
          <span className="numeral text-fg">{latest.value}</span>
          <span className="text-xs text-fg-subtle">{latest.when}</span>
        </p>
      ) : null}
      <div className="min-h-0 flex-1">
        <WidgetBody
          projectId={projectId}
          widget={data.widget}
          result={data.result}
          range={data.range}
          filters={{}}
          fill
        />
      </div>
    </div>
  );
}

/** What the alert watches, as a sentence, over its metric with the threshold as a line. */
function AlertBody({ data }: { data: Data<"alert"> }) {
  const { chart, rule, threshold } = data;
  const [first] = chart?.form.measures ?? [];
  const drawn = chart && first && !isEmptyResult(chart.result) ? { chart, first } : null;
  return (
    <div className={cn("flex flex-col justify-center gap-4", EVIDENCE_HEIGHT)}>
      <p className="text-[17px] leading-6 text-pretty text-fg">{rule}</p>
      {drawn ? (
        // The chart's labels stand on the page's ground: here, on the card's.
        <div className="min-h-0 flex-1 [&_.bg-app]:bg-raised">
          <ThresholdChart chart={drawn.chart} threshold={threshold} />
        </div>
      ) : chart ? (
        <p className="text-ui text-fg-subtle">No data for it in the last 7 days.</p>
      ) : null}
    </div>
  );
}

function ThresholdChart({
  chart: { form, result },
  threshold,
}: {
  chart: NonNullable<Data<"alert">["chart"]>;
  threshold: number;
}) {
  const [{ measure, aggregation }] = form.measures;
  const metric = getMetric(measure);
  const unit = metric?.unit ?? "count";
  const model = chartModel(result, aggregation, unit, "line");
  return (
    <MetricChart
      chart="line"
      model={{ ...model, scaleMax: Math.max(model.scaleMax, niceCeil(threshold)) }}
      result={result}
      unit={unit}
      label={`${metric?.label ?? "The metric"} ${aggregationLabel(aggregation)}`}
      threshold={threshold}
      fill
    />
  );
}

/** How long the run took, where the time went, and its steps on the run's own time. */
function RunBody({ data }: { data: Data<"run"> }) {
  const { run, steps } = data;
  const slowest = steps.slice(1).reduce<EvidenceStep | null>(
    // A parent holds its children's time: only a step with none under it is where time goes.
    (top, step) => (isLeaf(steps, step) && step.durationMs > (top?.durationMs ?? 0) ? step : top),
    null,
  );
  const share = slowest && run.durationMs > 0 ? slowest.durationMs / run.durationMs : 0;
  return (
    <div className={cn("flex flex-col justify-center gap-4", EVIDENCE_HEIGHT)}>
      <div className="flex flex-wrap items-end gap-x-4 gap-y-1">
        <p className="numeral text-fg">{formatDuration(run.durationMs)}</p>
        {slowest && share > 0 && share <= 1 ? (
          <p className="min-w-0 truncate pb-1 text-ui text-fg-muted @max-[440px]/split:order-last @max-[440px]/split:basis-full">
            <span className="font-medium text-fg">{slowest.name}</span> took{" "}
            {Math.round(share * 100)}% of it
          </p>
        ) : null}
        <RunState run={run} className="ml-auto pb-1" />
      </div>
      <ol aria-label="Steps of the run" className="flex flex-col">
        {steps.map((step) => (
          <li
            key={step.id}
            className="grid h-7 grid-cols-[minmax(6rem,32%)_minmax(0,1fr)_4rem] items-center gap-3 text-xs"
          >
            <span
              className={cn("truncate", step.depth === 0 ? "text-fg" : "text-fg-muted")}
              style={{ paddingLeft: Math.min(step.depth, 3) * 10 }}
              title={step.name}
            >
              {step.name}
            </span>
            <Bar step={step} className="h-1.5" />
            <span className="text-right text-fg-subtle tabular-nums">
              {step.failed ? <span className="sr-only">Failed, </span> : null}
              {formatDuration(step.durationMs)}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function RunsBody({ projectId, runs }: { projectId: string; runs: readonly EvidenceRun[] }) {
  return (
    <div className={cn("flex flex-col justify-center", EVIDENCE_HEIGHT)}>
      <ul aria-label="Runs" className="flex flex-col divide-y divide-line">
        {runs.slice(0, RUNS_SHOWN).map((run) => (
          <li key={run.traceId}>
            <Link
              href={traceHref(projectId, run.traceId)}
              className="group flex h-10 min-w-0 items-center gap-3 rounded-sm text-ui outline-none focus-visible:ring-2 focus-visible:ring-focus"
            >
              <span className="min-w-0 flex-1 truncate text-fg group-hover:underline">
                {run.title}
              </span>
              <RunState run={run} />
              <span className="w-14 shrink-0 text-right text-xs text-fg-muted tabular-nums">
                {formatDuration(run.durationMs)}
              </span>
              <span className="w-16 shrink-0 text-right text-xs text-fg-subtle tabular-nums @max-[440px]/split:hidden">
                {run.costUsd === null ? "Unpriced" : formatMoney(run.costUsd)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {runs.length > RUNS_SHOWN ? (
        <p className="pt-2 text-xs text-fg-subtle">{runs.length - RUNS_SHOWN} more in Details</p>
      ) : null}
    </div>
  );
}

function EvalBody({ data }: { data: Data<"eval"> }) {
  const total = totalOf(data);
  const { pass, invalid } = data.counts;
  return (
    <div className={cn("flex flex-col justify-center gap-5", EVIDENCE_HEIGHT)}>
      <div className="flex flex-col gap-2.5">
        <p className="text-xs text-fg-subtle">
          {data.running ? "Cases passed so far" : "Cases passed"}
        </p>
        <p className="numeral-lg text-fg">
          {pass}
          <Total>{total}</Total>
        </p>
        <span aria-hidden className="flex h-1.5 overflow-clip rounded-full bg-mark-track">
          <span
            className="rounded-full bg-success"
            style={{ width: `${total > 0 ? (pass / total) * 100 : 0}%` }}
          />
        </span>
        {invalid > 0 ? (
          <p className="text-xs text-fg-subtle">{invalid} more gave no valid result</p>
        ) : null}
      </div>
      {data.scorers.length > 0 ? (
        <ul aria-label="Scorers" className="flex flex-col divide-y divide-line">
          {data.scorers.slice(0, 3).map((scorer) => (
            <li key={scorer.name} className="flex h-9 items-center gap-3 text-ui">
              <span className="min-w-0 flex-1 truncate text-fg-muted">{scorer.name}</span>
              <span className="shrink-0 text-fg tabular-nums">
                {scorer.rated > 0 ? `${scorer.pass} of ${scorer.rated}` : "Not scored"}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function RunState({ run, className }: { run: EvidenceRun; className?: string }) {
  const [icon, word, tone] = run.failed
    ? [<CircleAlert key="icon" aria-hidden />, "Failed", "text-danger"]
    : run.incomplete
      ? [null, "Not ended", "text-fg-subtle"]
      : run.errors > 0
        ? [
            <CircleAlert key="icon" aria-hidden />,
            `${run.errors} ${run.errors === 1 ? "error" : "errors"}`,
            "text-warning",
          ]
        : [<Check key="icon" aria-hidden />, "Completed", "text-fg-subtle"];
  return (
    <span
      className={cn("flex shrink-0 items-center gap-1 text-xs [&_svg]:size-3.5", tone, className)}
    >
      {icon}
      {word}
    </span>
  );
}

function Bar({ step, className }: { step: EvidenceStep; className?: string }) {
  const left = Math.min(100, Math.max(0, step.offsetRatio * 100));
  const width = Math.min(100 - left, Math.max(0, step.durationRatio * 100));
  return (
    <span aria-hidden className={cn("relative block rounded-[2px] bg-mark-track/50", className)}>
      <span
        className={cn(
          "absolute inset-y-0 rounded-[2px]",
          step.failed ? "bg-danger" : KIND_DOT[step.kind],
        )}
        style={{ left: `${left}%`, width: `max(3px, ${width}%)` }}
      />
    </span>
  );
}

function Total({ children }: { children: ReactNode }) {
  return <span className="font-sans text-sm text-fg-subtle"> / {children}</span>;
}

function totalOf({ counts }: Data<"eval">): number {
  return counts.pass + counts.fail;
}

/** A step that has no step under it, among the shown ones. */
function isLeaf(steps: readonly EvidenceStep[], step: EvidenceStep): boolean {
  const next = steps[steps.indexOf(step) + 1];
  return !next || next.depth <= step.depth;
}

/** The first series of a chart over time, for the small picture; null for any other chart. */
function trendOf(data: Data<"chart">): (number | null)[] | null {
  const values = overTime(data)?.result.series[0]?.values ?? [];
  return values.length > 1 && values.some((value) => (value ?? 0) > 0) ? values : null;
}

/** The last reading of a chart with one line, and its day; null for any other chart. */
function latestOf(data: Data<"chart">): { value: string; when: string } | null {
  const drawn = overTime(data);
  if (!drawn || drawn.result.series.length !== 1) return null;
  const { result, unit } = drawn;
  const values = result.series[0]?.values ?? [];
  const index = values.findLastIndex((value) => value !== null);
  const [value, start] = [values[index], result.buckets[index]];
  if (value === undefined || !start) return null;
  return { value: formatMetric(value, unit), when: bucketName(start, result.bucket) };
}

/** A line or bar chart of one measure as its series over time. */
function overTime({ widget, result, range }: Data<"chart">) {
  const { query, chart } = widget;
  if (chart !== "line" && chart !== "bar") return null;
  if (result.kind !== "sql" || query.kind !== "sql" || !query.form) return null;
  const unit = getMetric(query.form.measures[0].measure)?.unit;
  if (!unit) return null;
  return { unit, result: formAsMetric(result, query.form, chart, rangeWindow(range)) };
}
