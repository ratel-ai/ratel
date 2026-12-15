import {
  AGGREGATIONS,
  type Aggregation,
  MEASURES,
  type MeasureId,
  metricQuery,
} from "@/lib/contracts/query";
import { getMetric } from "@/lib/synthesis/metrics/catalog";
import { formQuery } from "@/lib/views/dashboards/metric-rql";
import { formOf } from "@/lib/views/dashboards/widget";
import { ALERT_CHART } from "./parse-rule";
import {
  ALERT_OPERATORS,
  ALERT_WINDOWS,
  type AlertDraft,
  type AlertOperator,
  type AlertQuery,
  type AlertWindow,
  MAX_ALERT_NAME,
} from "./types";

/**
 * An alert from the person's words, the pure part: the request to the model and the check of its
 * answer. The model picks from a closed set (a trace measure, its aggregation, above or below, a
 * number, a window) and never writes a query: the draft's query is built here from the metric, as
 * the alerts page's own fields build it. So a draft always runs, and no RQL reaches the person.
 */

export const ALERT_WORDS_MAX = 500;

/** The draft of an alert, without where it posts: the person adds that, or the step does. */
export type AlertWordsDraft = Omit<AlertDraft, "destinationIds">;

export type AlertWordsParse = { ok: true; draft: AlertWordsDraft } | { ok: false };

/** The measures a draft may watch: the trace measures, which need no scorer and no day bucket. */
const WATCHED = (Object.keys(MEASURES) as MeasureId[]).filter(
  (id) => MEASURES[id].filterable && !MEASURES[id].byScorer,
);

export const ALERT_WORDS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["name", "measure", "aggregation", "operator", "threshold", "windowMinutes"],
  properties: {
    name: { type: "string" },
    measure: { type: "string", enum: WATCHED },
    aggregation: { type: "string", enum: [...AGGREGATIONS] },
    operator: { type: "string", enum: [...ALERT_OPERATORS] },
    threshold: { type: "number" },
    windowMinutes: { type: "integer", enum: [...ALERT_WINDOWS] },
  },
} as const;

/** One choice of what an alert watches: a trace measure with one aggregation, as `measure:aggregation`. */
export type WatchOption = { value: string; label: string };

/** What an alert can watch without a query written by hand, in the metric menu's order. */
export const WATCH_OPTIONS: readonly WatchOption[] = WATCHED.flatMap((id) =>
  MEASURES[id].aggregations.map((aggregation) => ({
    value: `${id}:${aggregation}`,
    label:
      MEASURES[id].aggregations.length > 1
        ? `${MEASURES[id].label} (${aggregation})`
        : MEASURES[id].label,
  })),
);

const PLAIN_SAVE_ERROR = "Could not save the alert. Try again.";
const TECHNICAL = /\b(rql|sql|select|query|compile|column|syntax)\b/i;

/** Why the words cannot be asked for, or null. */
export function wordsProblem(words: string): string | null {
  const text = words.trim();
  if (!text) return "Say what the alert should watch.";
  if (text.length > ALERT_WORDS_MAX) return `Say it in at most ${ALERT_WORDS_MAX} characters.`;
  return null;
}

/** The model's request: the measures it may pick, with their units, and the words. */
export function alertWordsRequest(words: string) {
  const measures = WATCHED.map((id) => {
    const metric = getMetric(id);
    return `- ${id} (${MEASURES[id].label}; aggregations: ${MEASURES[id].aggregations.join(", ")}; threshold in ${thresholdUnit(id)}): ${metric?.description ?? ""}`;
  }).join("\n");
  return {
    system: [
      "You turn one sentence into one alert on an AI agent's traces.",
      "The sentence may describe the agent instead of an alert: then pick the one alert that matters most for such an agent.",
      "Pick exactly one measure and one of its aggregations from this list:",
      measures,
      `operator: ${ALERT_OPERATORS.join(" or ")}. windowMinutes: one of ${ALERT_WINDOWS.join(", ")}.`,
      "threshold: a number of 0 or more, in the unit the list gives. A rate is a percent from 0 to 100.",
      "When the sentence gives no number, pick a sensible line for a production agent.",
      "name: a short title in sentence case, at most 60 characters, such as 'Error rate goes up'.",
      "Answer with the JSON object only.",
    ].join("\n"),
    user: words.trim(),
    schema: ALERT_WORDS_SCHEMA as unknown as Record<string, unknown>,
  };
}

/** The model's answer as an alert draft, or not ok when any field is outside the closed set. */
export function parseAlertWords(text: string): AlertWordsParse {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false };
  }
  if (!value || typeof value !== "object") return { ok: false };
  const answer = value as Record<string, unknown>;
  const measure = answer.measure as MeasureId;
  if (!WATCHED.includes(measure)) return { ok: false };
  const aggregation = answer.aggregation as Aggregation;
  if (!(MEASURES[measure].aggregations as readonly string[]).includes(aggregation))
    return { ok: false };
  const operator = answer.operator as AlertOperator;
  if (!ALERT_OPERATORS.includes(operator)) return { ok: false };
  const windowMinutes = answer.windowMinutes as AlertWindow;
  if (!ALERT_WINDOWS.includes(windowMinutes)) return { ok: false };
  const threshold = answer.threshold;
  if (typeof threshold !== "number" || !Number.isFinite(threshold) || threshold < 0)
    return { ok: false };
  const ratio = getMetric(measure)?.unit === "ratio";
  // A rate is a percent: one over 100 is no rate.
  if (ratio && threshold > 100) return { ok: false };
  // A draft with no name is named after what it watches: the person can change it before adding it.
  const name =
    (typeof answer.name === "string" ? answer.name.trim() : "") || MEASURES[measure].label;
  return {
    ok: true,
    draft: {
      name: name.slice(0, MAX_ALERT_NAME),
      query: metricAlertQuery(measure, aggregation),
      operator,
      threshold: ratio ? threshold / 100 : threshold,
      windowMinutes,
    },
  };
}

/** The query of one watch option; null when the option is not on the list. */
export function watchQuery(value: string): AlertQuery | null {
  if (!WATCH_OPTIONS.some((option) => option.value === value)) return null;
  const [measure, aggregation] = value.split(":") as [MeasureId, Aggregation];
  return metricAlertQuery(measure, aggregation);
}

/** The watch option of a query, or null when it is not one (a text written by hand). */
export function watchValue(query: AlertQuery | null): string | null {
  const measure = query?.form?.measures[0];
  if (!measure) return null;
  const value = `${measure.measure}:${measure.aggregation}`;
  return WATCH_OPTIONS.some((option) => option.value === value) ? value : null;
}

/** A save error as the person reads it: one that names a query or its text is said plainly. */
export function plainAlertError(error: string): string {
  return TECHNICAL.test(error) ? PLAIN_SAVE_ERROR : error;
}

function metricAlertQuery(measure: MeasureId, aggregation: Aggregation): AlertQuery {
  return formQuery(formOf(metricQuery(measure, aggregation)), ALERT_CHART, "hour");
}

function thresholdUnit(id: MeasureId): string {
  const unit = getMetric(id)?.unit;
  if (unit === "ratio") return "percent";
  if (unit === "usd") return "USD";
  return unit ?? "number";
}
