"use client";

import { Field, Input } from "@ratel/design-system/input";
import { Select } from "@ratel/design-system/select";
import { SegmentedControl } from "@ratel/design-system/tabs";
import { type MetricForm, metricQuery, parseQuery } from "@/lib/contracts/query";
import { getMetric, type MetricUnit } from "@/lib/synthesis/metrics/catalog";
import type { TraceFilterBarFacets } from "@/lib/synthesis/traces/v2/filters";
import {
  alertWindowText,
  thresholdFrom,
  thresholdInput,
  thresholdUnit,
  WINDOW_LABELS,
} from "@/lib/views/alerts/format";
import {
  ALERT_WINDOWS,
  type AlertOperator,
  type AlertQuery,
  type AlertWindow,
} from "@/lib/views/alerts/types";
import { formQuery } from "@/lib/views/dashboards/metric-rql";
import { formOf, sqlWidgetQuery } from "@/lib/views/dashboards/widget";
import { Choice } from "../dashboards/MetricFields";
import { MetricRqlFields } from "../dashboards/MetricWidgetFields";
import { AlertPreviewChart } from "./AlertPreviewChart";

/** An alert's text is written for one number: no bucket, no group. */
const ALERT_CHART = "number";
const DEFAULT_QUERY = alertQuery(formOf(metricQuery("error_rate", "rate")));
const OPERATORS: readonly { value: AlertOperator; label: string }[] = [
  { value: "above", label: "Above" },
  { value: "below", label: "Below" },
];

/** What an alert measures and when it fires, as the form holds it: the threshold as typed. */
export type AlertCondition = {
  query: AlertQuery;
  operator: AlertOperator;
  thresholdText: string;
  windowMinutes: AlertWindow;
};

/** A form's start: a rule's condition, or a query to measure (a widget's) with no threshold yet. */
export function alertConditionStart(
  rule: {
    query: AlertQuery | null;
    operator: AlertOperator;
    threshold: number;
    windowMinutes: AlertWindow;
  } | null,
  start: AlertQuery | null,
  windowMinutes: AlertWindow,
): AlertCondition {
  const query = startQuery(rule?.query ?? start);
  return {
    query,
    operator: rule?.operator ?? "above",
    // A threshold without its query has no unit.
    thresholdText: rule?.query ? thresholdInput(rule.threshold, unitOf(query)) : "",
    windowMinutes: rule?.windowMinutes ?? windowMinutes,
  };
}

/** The threshold in the stored unit; null while it is not a number of 0 or more. */
export function conditionThreshold(condition: AlertCondition): number | null {
  return thresholdFrom(condition.thresholdText, unitOf(condition.query));
}

/** What is measured: a metric with its filters, or a text written by hand. */
export function AlertMetricFields({
  value,
  onChange,
  facets,
}: {
  value: AlertCondition;
  onChange: (next: AlertCondition) => void;
  facets: TraceFilterBarFacets;
}) {
  const unit = unitOf(value.query);
  return (
    <MetricRqlFields
      query={value.query}
      chart={ALERT_CHART}
      bucket={() => "hour"}
      groupBy={false}
      result={null}
      facets={facets}
      window="The alert's window is its window."
      onForm={(form: MetricForm) =>
        onChange({
          ...value,
          query: alertQuery(form),
          // A threshold in another unit is another threshold.
          thresholdText:
            getMetric(form.measures[0].measure)?.unit !== unit ? "" : value.thresholdText,
        })
      }
      onText={(text) => onChange({ ...value, query: sqlWidgetQuery(text), thresholdText: "" })}
    />
  );
}

/** When it fires: above or below a threshold over a window, what the window reads, and a preview. */
export function AlertConditionRow({
  projectId,
  value,
  onChange,
  thresholdMissing = false,
  plainErrors = false,
  note = true,
  preview = true,
}: {
  projectId: string;
  value: AlertCondition;
  onChange: (next: AlertCondition) => void;
  /** A save was tried without a threshold: the field says what it needs. */
  thresholdMissing?: boolean;
  /** Say a preview error in plain words, never its query text (onboarding). */
  plainErrors?: boolean;
  /** False leaves out the line on what the window reads (onboarding: the fields say enough). */
  note?: boolean;
  /** False leaves out the preview chart: a project with no runs yet has nothing to draw. */
  preview?: boolean;
}) {
  const unit = unitOf(value.query);
  const threshold = conditionThreshold(value);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
        <Choice label="Alert when the value is">
          <SegmentedControl
            label="Operator"
            options={OPERATORS}
            value={value.operator}
            onValueChange={(operator) => onChange({ ...value, operator })}
          />
        </Choice>
        <Field
          label={thresholdUnit(unit) ? `Threshold (${thresholdUnit(unit)})` : "Threshold"}
          error={
            thresholdMissing && threshold === null ? "Enter a number of 0 or more." : undefined
          }
          className="w-44"
        >
          {(control) => (
            <Input
              {...control}
              type="number"
              inputMode="decimal"
              min={0}
              step="any"
              value={value.thresholdText}
              onChange={(event) => onChange({ ...value, thresholdText: event.currentTarget.value })}
            />
          )}
        </Field>
        <Field label="Over the last" className="w-40">
          {({ id }) => (
            <Select
              id={id}
              className="w-full"
              options={ALERT_WINDOWS.map((minutes) => ({
                value: String(minutes),
                label: WINDOW_LABELS[minutes],
              }))}
              value={String(value.windowMinutes)}
              onValueChange={(next) =>
                onChange({ ...value, windowMinutes: Number(next) as AlertWindow })
              }
            />
          )}
        </Field>
      </div>
      {note ? (
        <p className="text-xs text-fg-subtle">
          {value.query.form
            ? alertWindowText(value.query.form.measures[0].aggregation)
            : "The query runs over the last window, on traces by when they became known. It must give one row with one number. An error marks the alert as failing: it does not fire."}
        </p>
      ) : null}
      {preview ? (
        <AlertPreviewChart
          projectId={projectId}
          query={value.query}
          windowMinutes={value.windowMinutes}
          threshold={threshold}
          plainErrors={plainErrors}
        />
      ) : null}
    </div>
  );
}

/** The number of a Custom text has no unit: it is compared as it is. */
function unitOf(query: AlertQuery): MetricUnit {
  return (query.form && getMetric(query.form.measures[0].measure)?.unit) || "count";
}

/** A query the contract no longer allows cannot be edited: the form starts again. */
function startQuery(query: AlertQuery | null): AlertQuery {
  return query && parseQuery(query).ok ? query : DEFAULT_QUERY;
}

/** The query of kind sql of an alert's selection: its text gives one row with one number. */
function alertQuery(form: MetricForm): AlertQuery {
  return formQuery(form, ALERT_CHART, "hour");
}
