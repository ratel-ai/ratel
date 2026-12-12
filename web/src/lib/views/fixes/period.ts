import { formatDuration } from "@/lib/readings/tool-explorer/view";
import { formatTokens } from "@/lib/synthesis/tool-crafter/suggestion-model";
import { formatMoney } from "@/lib/synthesis/traces/v2/format";
import type { FixGain, FixSavings } from "@/lib/views/fixes/types";

export const SAVINGS_PERIODS = {
  day: { days: 1, label: "per day" },
  week: { days: 7, label: "per week" },
  month: { days: 30, label: "per month" },
} as const;
export type SavingsPeriod = keyof typeof SAVINGS_PERIODS;

/** Scale measured totals to the selected period. Unknown windows have no rate. */
export function savingsForPeriod(
  savings: FixSavings,
  windowDays: number | null,
  period: SavingsPeriod,
): FixSavings {
  const scale =
    windowDays !== null && Number.isFinite(windowDays) && windowDays > 0
      ? SAVINGS_PERIODS[period].days / windowDays
      : null;
  const value = (n: number | null) => (n === null || scale === null ? null : n * scale);
  return { tokens: value(savings.tokens), usd: value(savings.usd), ms: value(savings.ms) };
}

/** What a fix's effect is made of, one figure each: the icon names the measure, the words stay for a tooltip. */
export type SavingsMeasure = "failed" | "extra" | "resent" | "tokens" | "cost" | "waiting";

export interface SavingsPart {
  measure: SavingsMeasure;
  /** The figure alone, as the icon shows it: "−64", "−8.8M", "−$1.80", "−12 s". */
  value: string;
  /** The figure with its words, as the text reads: "−64 failed calls". */
  text: string;
}

/**
 * A fix's effect over the period, one part per measure, in the order the text reads. Null when
 * nothing was measured.
 */
export function fixSavingsParts(
  gain: FixGain | null,
  period: SavingsPeriod = "month",
): { parts: SavingsPart[]; period: string } | null {
  if (!gain) return null;
  const savings = savingsForPeriod(gain, gain.windowDays, period);
  const parts: SavingsPart[] = [];
  // A session issue's fix: the calls its issue wastes come first, they are what the change removes.
  const scale =
    gain.windowDays !== null && gain.windowDays > 0
      ? SAVINGS_PERIODS[period].days / gain.windowDays
      : null;
  const wasted = gain.wasted && scale !== null ? Math.round(gain.wasted.calls * scale) : 0;
  if (gain.wasted && wasted > 0) {
    const value = `−${wasted.toLocaleString("en-US")}`;
    const measure = gain.wasted.failed ? "failed" : "extra";
    parts.push({ measure, value, text: `${value} ${measure} ${wasted === 1 ? "call" : "calls"}` });
  }
  const resent = gain.wasted && scale !== null ? gain.wasted.bytes * scale : 0;
  if (resent >= 1_000) {
    const value = `−${resent >= 1_000_000 ? `${(Math.round(resent / 100_000) / 10).toLocaleString("en-US")} MB` : `${Math.round(resent / 1_000).toLocaleString("en-US")} KB`}`;
    parts.push({ measure: "resent", value, text: `${value} sent again` });
  }
  if (savings.tokens !== null) {
    const value = `−${formatTokens(savings.tokens)}`;
    parts.push({ measure: "tokens", value, text: `${value} tokens` });
  }
  if (savings.usd !== null) {
    const value = `−${formatMoney(savings.usd)}`;
    parts.push({ measure: "cost", value, text: value });
  }
  if (savings.ms !== null) {
    const value = `−${formatDuration(savings.ms)}`;
    parts.push({ measure: "waiting", value, text: `${value} waiting` });
  }
  return parts.length > 0 ? { parts, period: SAVINGS_PERIODS[period].label } : null;
}

export function fixSavingsText(
  gain: FixGain | null,
  period: SavingsPeriod = "month",
): string | null {
  const read = fixSavingsParts(gain, period);
  return read ? `${read.parts.map((part) => part.text).join(" · ")} ${read.period}` : null;
}
