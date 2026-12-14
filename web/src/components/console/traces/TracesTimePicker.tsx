"use client";

import { TimeRangePicker } from "@ratel/design-system/time-range-picker";
import {
  applyTimeFields,
  isQuickRangeOf,
  searchQuickRanges,
  TRACE_QUICK_RANGES,
  type TraceQuickRange,
  type TraceTimeWindow,
  traceTimeWindowLabel,
  withQuickRange,
} from "@/lib/synthesis/traces/v2/time-range";
import type { SearchUpdate } from "./navigation";

/**
 * The time range picker of the Traces tabs and Dashboards (RTL-25, RTL-35): the design system's
 * `TimeRangePicker` on Ratel's ranges. A quick range or an applied From and To writes `range`,
 * `from` and `to` (`time-range.ts`), which the tabs carry; the page resolves them into the one
 * interval its summary, chart and list read. Every time is UTC.
 */
export function TracesTimePicker({
  timeWindow,
  onSearchChange,
  anchor = "time-range",
}: {
  timeWindow: TraceTimeWindow;
  /** Applies a new query string (the page owns navigation and its pending state). */
  onSearchChange: (next: SearchUpdate) => void;
  anchor?: string;
}) {
  const quick = (range: TraceQuickRange) => ({
    key: quickKey(range),
    label: range.label,
    hint: range.preset ? undefined : `${range.from} to ${range.to}`,
  });
  return (
    <TimeRangePicker
      label={traceTimeWindowLabel(timeWindow)}
      detail={`${timeWindow.since.replace("T", " ").slice(0, 19)} to ${timeWindow.until.replace("T", " ").slice(0, 19)} UTC`}
      timeZone="UTC"
      from={timeWindow.fromText}
      to={timeWindow.toText}
      quickRanges={TRACE_QUICK_RANGES.map(quick)}
      selectedKey={
        TRACE_QUICK_RANGES.find((range) => isQuickRangeOf(range, timeWindow))
          ? quickKey(TRACE_QUICK_RANGES.find((range) => isQuickRangeOf(range, timeWindow))!)
          : null
      }
      searchQuickRanges={(text) => searchQuickRanges(text).map(quick)}
      onQuickRange={(key) => {
        const range = TRACE_QUICK_RANGES.find((item) => quickKey(item) === key);
        if (range) onSearchChange((current) => withQuickRange(current, range));
      }}
      onApply={(from, to) => {
        // Checked once against now; the page reads the applied range again on its own clock.
        const checked = applyTimeFields("", from, to, new Date());
        if ("error" in checked) return checked.error;
        onSearchChange((current) => {
          const applied = applyTimeFields(current, from, to, new Date());
          return "search" in applied ? applied.search : current;
        });
        return null;
      }}
      anchor={anchor}
    />
  );
}

function quickKey(range: TraceQuickRange): string {
  return range.preset ?? `${range.from}|${range.to}`;
}
