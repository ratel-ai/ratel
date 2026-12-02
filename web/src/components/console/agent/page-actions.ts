import { RANGE_PRESETS, type RangePreset } from "@/lib/synthesis/dashboard";
import type { TraceFilter } from "@/lib/synthesis/traces/trace-filters";
import { withRangePreset } from "@/lib/synthesis/traces/v2/filters";
import { withBarFilter } from "@/lib/views/dashboards/filters";
import type { PageAction } from "./PageContext";

/**
 * The page actions that Explore and a dashboard share (plan decision page-context-and-ui-tools):
 * set the time range and set a filter, the way the member does it with the time menu and the
 * filter bar. Each changes the address only, so it needs no approval.
 */

const FILTER_KEYS = {
  environment: "environments",
  service: "services",
  model: "models",
  agent: "agents",
} as const satisfies Record<string, keyof TraceFilter>;

/** Set the time range: one of the presets of the time menu. */
export function timeRangeAction(go: (next: (current: string) => string) => void): PageAction {
  const presets = RANGE_PRESETS.map(({ id }) => id);
  return {
    title: "Set the time range",
    description: "Show another time range, as the time menu does.",
    params: { preset: `One of ${presets.join(", ")}.` },
    run: (params) => {
      const preset = presets.find((id) => id === params.preset) as RangePreset | undefined;
      if (!preset) throw new Error(`Pick a preset: ${presets.join(", ")}.`);
      go((current) => withRangePreset(current, preset));
      return `The time range is now ${preset}.`;
    },
  };
}

/** Set one filter of the filter bar; no values removes it. */
export function filterAction(changeBar: (next: (bar: string) => string) => void): PageAction {
  const fields = Object.keys(FILTER_KEYS);
  return {
    title: "Set a filter",
    description: "Narrow the page to some values of one field, as the filter bar does.",
    params: {
      field: `One of ${fields.join(", ")}.`,
      values: "The values to keep, as a list; an empty list removes the filter.",
    },
    run: (params) => {
      const field = fields.find((name) => name === params.field) as
        | keyof typeof FILTER_KEYS
        | undefined;
      if (!field) throw new Error(`Pick a field: ${fields.join(", ")}.`);
      const values = (Array.isArray(params.values) ? params.values : [params.values])
        .filter((value): value is string => typeof value === "string" && value.trim() !== "")
        .map((value) => value.trim());
      const key = FILTER_KEYS[field];
      changeBar((bar) =>
        withBarFilter(bar, (filter) => ({ ...filter, [key]: values.length ? values : undefined })),
      );
      return values.length
        ? `The ${field} filter is now ${values.join(" or ")}.`
        : `The ${field} filter is off.`;
    },
  };
}
