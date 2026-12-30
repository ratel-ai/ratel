"use client";

import { useState } from "react";
import { WidgetBody } from "@/components/console/dashboards/WidgetBody";
import { getMetric, nothingIsZero } from "@/lib/synthesis/metrics/catalog";
import { WINDOW_LABELS } from "@/lib/views/alerts/format";
import { chartModel, formatMetric } from "@/lib/views/dashboards/chart-model";
import { sqlResultNotes } from "@/lib/views/dashboards/sql-chart";
import { aggregationLabel } from "@/lib/views/dashboards/widget";
import type { CardEvidenceData, EvidencePlan } from "@/lib/views/home/card-evidence";
import {
  chartNote,
  countsWhole,
  limitFits,
  limitReading,
  wholeOnly,
  wrongSideNote,
} from "@/lib/views/home/evidence-reading";
import { overTime } from "@/lib/views/home/pictures/choose";
import { FactRows } from "./FactsEvidence";
import { Hero, PARAGRAPH, TEXT } from "./frame";
import { LineNames, TimeChart } from "./TimeChart";

/** The evidence that is a chart: a widget of a dashboard, and an alert with its limit. */

type Data<K extends CardEvidenceData["kind"]> = Extract<CardEvidenceData, { kind: K }>;

/** This many names stand beside the number; more of them have a row of their own. */
const NAMES_BESIDE = 3;
const LONG_FIGURE = 7;

export function ChartEvidence({ projectId, data }: { projectId: string; data: Data<"chart"> }) {
  const [now] = useState(() => new Date());
  const drawn = overTime(data);
  const { query } = data.widget;
  const measure = query.kind === "sql" ? query.form?.measures[0] : undefined;
  if (!drawn || !measure) {
    return (
      <div className="min-h-70 flex-1">
        <WidgetBody
          projectId={projectId}
          widget={data.widget}
          result={data.result}
          range={data.range}
          filters={{}}
          fill
        />
      </div>
    );
  }
  const { result, unit } = drawn;
  const model = chartModel(result, measure.aggregation, unit, "line");
  const [first] = model.series;
  const metric = getMetric(measure.measure)?.label ?? "The metric";
  const what = whatOf(metric, measure.aggregation);
  const named = model.series.length > 1;
  const note = chartNote({
    values: first?.values ?? [],
    ...result,
    unit,
    // With more lines, the number is the one of the first.
    what: named && first?.label ? `${what} of ${first.label}` : what,
    soFar: nothingIsZero(measure.aggregation) ? { now } : null,
  });
  // A cut result is said, as each table and chart of a result does.
  const notes = [model.note, ...(data.result.kind === "sql" ? sqlResultNotes(data.result) : [])];
  const beside = model.series.length <= NAMES_BESIDE && (note?.figure.length ?? 0) <= LONG_FIGURE;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="flex shrink-0 items-start justify-between gap-6">
        {note ? (
          <Hero figure={note.figure} what={note.what} detail={note.change} />
        ) : (
          <Hero figure="–" what={what} detail="No reading in the last 7 days" />
        )}
        {named && beside ? (
          <LineNames
            series={model.series}
            className="shrink-0 flex-col pt-2 @max-[540px]/evidence:hidden"
          />
        ) : null}
      </div>
      {named ? (
        <LineNames
          series={model.series}
          className={beside ? "flex-wrap @min-[540px]/evidence:hidden" : "flex-wrap"}
        />
      ) : null}
      <TimeChart
        model={model}
        result={result}
        unit={unit}
        label={`${metric} ${aggregationLabel(measure.aggregation)}`}
        now={now}
        className="h-65 @min-[540px]/evidence:h-auto @min-[540px]/evidence:flex-1"
      />
      {notes.map((text) =>
        text ? (
          <p key={text} className="line-clamp-2 shrink-0 text-xs text-fg-subtle" title={text}>
            {text}
          </p>
        ) : null,
      )}
    </div>
  );
}

export function AlertEvidence({
  data,
  facts,
}: {
  data: Data<"alert">;
  facts: EvidencePlan["facts"];
}) {
  const { chart, rule, threshold, below, windowMinutes } = data;
  const measure = chart?.form.measures[0];
  const rules = `${rule}.`;
  // A query with no chart, or one that did not answer: the rule, and what the card found.
  if (!chart || !measure) {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-6">
        <p className={`shrink-0 text-pretty text-fg ${PARAGRAPH}`}>{rules}</p>
        {facts.length > 0 ? <FactRows facts={facts} /> : null}
      </div>
    );
  }
  const { result, since, until } = chart;
  // The time of the data, not of the page: a card can stay open for hours.
  const now = new Date(until);
  const metric = getMetric(measure.measure);
  const unit = metric?.unit ?? "count";
  // The count of one hour says nothing of a limit for 5 minutes: then the chart stands alone.
  const limits = { ...measure, bucket: result.bucket, windowMinutes, below };
  const fits = limitFits(limits);
  const whole = countsWhole(limits);
  const drawn = chartModel(result, measure.aggregation, unit, "line");
  const model = whole
    ? {
        ...drawn,
        series: drawn.series.map((item) => ({
          ...item,
          values: wholeOnly({ ...result, values: item.values, since, until }),
        })),
      }
    : drawn;
  const values = model.series[0]?.values ?? [];
  const label = metric?.label ?? "The metric";
  const { wrongDays, extreme } = limitReading({ values, ...result, threshold, below });
  const note = fits
    ? extreme && {
        figure: String(wrongDays),
        what: wrongSideNote({ wrongDays, below, ...result }),
        change: `${below ? "Lowest" : "Highest"}: ${formatMetric(extreme.value, unit)}, ${extreme.at}`,
      }
    : chartNote({
        values,
        ...result,
        unit,
        what: whatOf(label, measure.aggregation),
        soFar: { now },
      });
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <p className={`shrink-0 text-pretty text-fg-muted ${TEXT}`}>{rules}</p>
      {note ? <Hero figure={note.figure} what={note.what} detail={note.change} /> : null}
      <TimeChart
        model={model}
        result={result}
        unit={unit}
        label={`${label} ${aggregationLabel(measure.aggregation)}`}
        limit={fits ? { value: threshold, below } : undefined}
        now={now}
        className="h-65 @min-[540px]/evidence:h-auto @min-[540px]/evidence:flex-1"
      />
      {fits ? null : (
        <p className="shrink-0 text-xs text-fg-subtle">
          Each reading is one {result.bucket}. The limit is for {WINDOW_LABELS[windowMinutes]}, so
          it is not on this chart.
        </p>
      )}
      {whole ? (
        <p className="shrink-0 text-xs text-fg-subtle">Only whole {result.bucket}s are counted.</p>
      ) : null}
    </div>
  );
}

/** The runs that fail like the ones of a fix, day by day. */
export function LiveRuns({
  label,
  total,
  points,
  state,
}: {
  label: string;
  total: string;
  /** Where the test of the fix is: "No test result yet". */
  state: string;
  points: readonly { day: string; value: number }[];
}) {
  const [now] = useState(() => new Date());
  const values = points.map(({ value }) => value);
  const result = {
    kind: "metric" as const,
    bucket: "day" as const,
    buckets: points.map(({ day }) => `${day}T00:00:00.000Z`),
    series: [{ groups: [], total: null, samples: 1, values }],
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <Hero figure={total} what={label} detail={`In the last 7 days. ${state}`} />
      <TimeChart
        model={chartModel(result, "count", "count", "line")}
        result={result}
        unit="count"
        label={label}
        now={now}
        className="h-50 min-h-30 @min-[540px]/evidence:h-auto @min-[540px]/evidence:flex-1"
      />
    </div>
  );
}

/** "p95", or the name of the metric for a count, a total and an average. */
function whatOf(metric: string, aggregation: Parameters<typeof aggregationLabel>[0]): string {
  return aggregation === "p50" || aggregation === "p95" ? aggregationLabel(aggregation) : metric;
}
