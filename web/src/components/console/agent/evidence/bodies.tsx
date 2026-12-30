"use client";

import { cn } from "@ratel/design-system/cn";
import { Check, CircleAlert } from "lucide-react";
import Link from "next/link";
import { MetricChart } from "@/components/console/dashboards/MetricChart";
import { WidgetBody } from "@/components/console/dashboards/WidgetBody";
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
import { aggregationLabel } from "@/lib/views/dashboards/widget";
import type { CardEvidenceData, EvidenceRun, EvidenceStep } from "@/lib/views/home/card-evidence";
import { overTime } from "@/lib/views/home/pictures/choose";
import { traceHref } from "@/lib/views/scorers/paths";
import { ChangedLines, PreviewLine } from "./parts";

/**
 * The evidence that is read from the project, as a card draws it: one clear picture on the card's
 * own surface, with no frame around it. Each body fills the room of its skeleton
 * (`EVIDENCE_HEIGHT`), so nothing moves when it lands.
 */

const RUNS_SHOWN = 5;
const SCORERS_SHOWN = 4;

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

/** Evidence with no picture on the card as one small line, for a card in one column. */
export function EvidencePreview({ data }: { data: CardEvidenceData }) {
  switch (data.kind) {
    case "chart":
      return (
        <PreviewLine
          label={data.widget.title || "Last 7 days"}
          text="Open it to see the numbers."
        />
      );
    case "fix":
      return (
        <PreviewLine
          label={data.title}
          text={data.lines?.find(({ type }) => type === "add")?.text ?? data.changes[0] ?? ""}
        />
      );
    default:
      return null;
  }
}

/** The project's own chart, under the figure of its latest day when it has one line. */
function ChartBody({ projectId, data }: { projectId: string; data: Data<"chart"> }) {
  const latest = latestOf(data);
  return (
    <div className="h-full flex flex-col gap-3 [&_.bg-app]:bg-raised">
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
    <div className="h-full flex flex-col justify-center gap-4">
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
  const { run, steps, slowest } = data;
  const share = slowest && run.durationMs > 0 ? slowest.durationMs / run.durationMs : 0;
  return (
    <div className="h-full flex flex-col justify-center gap-4">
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
    <div className="h-full flex flex-col justify-center">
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

/** What each scorer said of the cases. How many of them pass is the picture of the message. */
function EvalBody({ data }: { data: Data<"eval"> }) {
  const { pass, fail, invalid } = data.counts;
  const total = pass + fail;
  const shown = data.scorers.slice(0, SCORERS_SHOWN);
  return (
    <div className="h-full flex flex-col justify-center gap-5">
      <div className="flex flex-wrap justify-between gap-x-4 text-ui">
        <p className="text-fg-subtle">
          {total} {data.unit}
          {total === 1 ? "" : "s"}
          {data.running ? " so far" : ""}
          {invalid > 0 ? `, ${invalid} more gave no valid result` : ""}
        </p>
        <p className="font-medium text-fg tabular-nums">
          {pass} passed, {fail} failed
        </p>
      </div>
      {shown.length > 0 ? (
        <ul aria-label="Scorers" className="flex flex-col gap-5">
          {shown.map((scorer) => (
            <li key={scorer.name} className="flex flex-col gap-2">
              <span className="flex items-center gap-3 text-ui">
                <span className="min-w-0 flex-1 truncate text-fg">{scorer.name}</span>
                <span className="shrink-0 text-fg-muted tabular-nums">
                  {scorer.rated > 0 ? `${scorer.pass} of ${scorer.rated}` : "Not scored"}
                </span>
              </span>
              <span aria-hidden className="flex h-1.5 overflow-clip rounded-full bg-mark-track">
                <span
                  className="rounded-full bg-success"
                  style={{
                    width: `${scorer.rated > 0 ? (scorer.pass / scorer.rated) * 100 : 0}%`,
                  }}
                />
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
