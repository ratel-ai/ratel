import type { RangePreset, ResolvedRange } from "@/lib/synthesis/dashboard";
import {
  type TraceTimeWindow,
  type TraceWindowKind,
  traceTimeWindow,
} from "@/lib/synthesis/traces/v2/time-range";
import {
  DEFAULT_TRACE_RANGE,
  resolveTraceRange,
  type TraceListSearchParams,
} from "@/lib/synthesis/traces/view";
import type { DashboardRange } from "@/lib/views/dashboards/links";
import { resolveWidgetRange } from "@/lib/views/dashboards/range";

/**
 * A dashboard's time range (RTL-35): the range of the address, as the Traces picker writes it
 * (day presets, days, exact instants, relative From and To), else the dashboard's saved range.
 */
export interface DashboardTimeWindow {
  /** What every widget reads on the server: `since` in, `until` out. */
  resolved: ResolvedRange;
  /** The shared time picker's window. */
  picker: TraceTimeWindow;
  /** The range of the links, previews and the agent: instants for an exact or relative range. */
  range: DashboardRange;
}

export function dashboardTimeWindow(
  search: TraceListSearchParams,
  saved: RangePreset | null,
  now: Date,
): DashboardTimeWindow {
  // The saved range, unless the address has one.
  const own = search.range || search.from || search.to;
  const params = own ? search : { ...search, range: saved ?? undefined };
  const resolved = resolveTraceRange(params, now);
  const { preset, from, to } = resolveWidgetRange(params, now);
  return { resolved, picker: traceTimeWindow(params, resolved, now), range: { preset, from, to } };
}

/**
 * The range "Save as default" stores: only a day preset. Days, exact instants and relative
 * ranges are a look of the moment, so the saved range stays. The default with nothing saved
 * stays nothing.
 */
export function savedRangeOf(
  shown: TraceWindowKind,
  saved: RangePreset | null,
): RangePreset | null {
  if (shown === "custom" || shown === "exact" || shown === "relative") return saved;
  return saved === null && shown === DEFAULT_TRACE_RANGE ? null : shown;
}
