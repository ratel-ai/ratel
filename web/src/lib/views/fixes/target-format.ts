import { formatDuration, formatInteger, formatPercent } from "@/lib/synthesis/traces/v2/format";

/** A target's value as the page says it: a share as a percentage, a time as a duration, a count as a number. */
export function targetValue(value: number, unit: "share" | "ms" | "count"): string {
  if (unit === "share") return formatPercent(value);
  if (unit === "ms") return formatDuration(value);
  return formatInteger(value);
}
