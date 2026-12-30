"use client";

import { EmptyState } from "@ratel/design-system/states";
import { ChartColumn } from "lucide-react";
import { niceCeil } from "@/lib/platform/chart";
import { getMetric } from "@/lib/synthesis/metrics/catalog";
import { chartModel, isEmptyResult } from "@/lib/views/dashboards/chart-model";
import { metricOfForm, queryName } from "@/lib/views/dashboards/widget";
import type { IncidentChart as IncidentChartData } from "@/lib/views/incidents/page";
import type { AlertIncident } from "@/lib/views/incidents/types";
import { type ChartMark, MetricChart } from "../dashboards/MetricChart";

/**
 * The rule's measure around the incident: the threshold as a dashed line, the incident shaded from
 * its open to its end, and its open and resolve marked. Null `chart`: a rule of Custom RQL text.
 */
export function IncidentChart({
  incident,
  chart,
}: {
  incident: Pick<AlertIncident, "query" | "threshold" | "openedAt" | "resolvedAt">;
  chart: IncidentChartData | null;
}) {
  const form = incident.query?.form;
  if (!incident.query)
    return (
      <EmptyState
        icon={ChartColumn}
        title="No chart for this rule"
        description="The rule's stored query needs attention: it cannot be read."
      />
    );
  if (!chart || !form)
    return (
      <EmptyState
        icon={ChartColumn}
        title="No chart for this rule"
        description="A rule of RQL text gives one number. Open it in Explore to read it over time."
      />
    );
  const { result, until } = chart;
  if (isEmptyResult(result))
    return (
      <EmptyState
        icon={ChartColumn}
        title="No data around the incident"
        description="No trace of the rule's filter started in this range."
      />
    );
  const query = metricOfForm(form);
  const [{ measure, aggregation }] = query.measures;
  const unit = getMetric(measure)?.unit ?? "count";
  const model = chartModel(result, aggregation, unit, "line");
  const marks: ChartMark[] = [
    { at: incident.openedAt, label: "Opened", tone: "danger" },
    ...(incident.resolvedAt
      ? [{ at: incident.resolvedAt, label: "Resolved", tone: "success" as const }]
      : []),
  ];
  return (
    <div className="rounded-lg border border-line bg-raised p-4 shadow-card">
      <MetricChart
        chart="line"
        model={{ ...model, scaleMax: Math.max(model.scaleMax, niceCeil(incident.threshold)) }}
        result={result}
        unit={unit}
        label={queryName(query)}
        threshold={incident.threshold}
        marks={marks}
        band={{ from: incident.openedAt, to: incident.resolvedAt ?? until }}
      />
      <p className="mt-2 text-xs text-fg-subtle">
        {`Each point is one ${result.bucket}. Here a trace counts when it started; the alert compares its window, by when traces are known.`}
      </p>
    </div>
  );
}
