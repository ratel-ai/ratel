import { getMetric } from "@/lib/synthesis/metrics/catalog";
import { rangeWindow } from "@/lib/views/dashboards/links";
import { formAsMetric } from "@/lib/views/dashboards/sql-chart";
import { alertOf, type CardEvidenceData, cardEvidence } from "../card-evidence";
import { drawnFromCard, hasPicture, liveTrend } from "../card-paper";
import { countsWhole, limitFits, wholeOnly } from "../evidence-reading";
import type { NeedsYouCard } from "../needs-you";
import { type FixRing, fixRing, ringOf } from "./fix-ring";

/**
 * What the picture of a card draws, from the card and what the project's data says of it. Pure. The
 * picture has only what is there: data that cannot be drawn, or a read that failed, is a calm plain.
 */

export type HillsLimit = { value: number; side: "above" | "below" };

/** What a time with no reading is: nothing happened, or nothing is known. */
export type HillsGaps = "fall" | "stop";

type TunnelStep = {
  /** Shares of the run's time, from 0 to 1. */
  from: number;
  to: number;
  /** The step that the picture is about. */
  marked: boolean;
};

/** `startedAt` is an ISO time; without it, the order of the runs is all that is known. */
type StemsRun = { durationMs: number; failed: boolean; startedAt?: string };

export type CardPicture =
  | FixRing
  | {
      kind: "hills";
      values: (number | null)[];
      /** The value at the top. */
      max: number;
      limit: HillsLimit | null;
      /** An alert whose limit is left out: it is still the sea of an alert, not a chart. */
      sea?: true;
      gaps: HillsGaps;
    }
  | { kind: "tunnel"; steps: TunnelStep[] }
  | { kind: "stems"; runs: StemsRun[] }
  /** Nothing to draw where a picture was to come; `limit`: the height of an alert's limit, 0 to 1. */
  | { kind: "plain"; limit: number | null };

type PictureCard = Parameters<typeof hasPicture>[0];
type Data<K extends CardEvidenceData["kind"]> = Extract<CardEvidenceData, { kind: K }>;

const PLAIN: CardPicture = { kind: "plain", limit: null };

/** Null for a card with no picture. `data` is null when the read gave nothing. */
export function cardPicture(card: PictureCard, data: CardEvidenceData | null): CardPicture | null {
  if (!hasPicture(card)) return null;
  if (card.fix && drawnFromCard(card)) return ofFix(card.fix);
  switch (data?.kind) {
    case "chart": {
      const drawn = overTime(data);
      return ofValues(drawn?.result.series[0]?.values, { unit: drawn?.unit });
    }
    case "alert":
      return ofAlert(card, data);
    case "run":
      return ofRun(data);
    case "runs":
      return { kind: "stems", runs: data.runs };
    case "eval":
      return (
        ringOf({ passed: data.counts.pass, total: data.counts.pass + data.counts.fail }) ?? PLAIN
      );
    default:
      return cardEvidence(card)?.body.kind === "alert" ? ofAlert(card, null) : PLAIN;
  }
}

/** A line or bar chart of one measure as its series over time; null for any other chart. */
export function overTime({ widget, result, range }: Data<"chart">) {
  const { query, chart } = widget;
  if (chart !== "line" && chart !== "bar") return null;
  if (result.kind !== "sql" || query.kind !== "sql" || !query.form) return null;
  const unit = getMetric(query.form.measures[0].measure)?.unit;
  if (!unit) return null;
  return { unit, result: formAsMetric(result, query.form, chart, rangeWindow(range)) };
}

function ofFix(fix: NonNullable<NeedsYouCard["fix"]>): CardPicture {
  return fixRing(fix) ?? ofValues(liveTrend(fix) ?? undefined, {});
}

/**
 * The metric with the limit; with no reading, the limit alone. The rules are the ones of the large
 * chart: a limit for another time than the one of a reading is left out, and so is a part of an hour
 * where a low value is the alarm.
 */
function ofAlert(card: PictureCard, data: Data<"alert"> | null): CardPicture {
  const alert = alertOf(card);
  const unit = getMetric(alert?.measure ?? "")?.unit;
  const threshold = data?.threshold ?? alert?.threshold ?? null;
  const chart = data?.chart;
  const [measure] = chart?.form.measures ?? [];
  let values = chart?.result.series[0]?.values;
  if (chart && measure && values) {
    const rule = { ...data, ...measure, bucket: chart.result.bucket };
    if (!limitFits(rule)) {
      const picture = ofValues(values, { unit });
      return picture.kind === "hills" ? { ...picture, sea: true } : picture;
    }
    if (countsWhole(rule)) values = wholeOnly({ ...chart, ...chart.result, values });
  }
  if (threshold === null) return PLAIN;
  const picture = ofValues(values, {
    unit,
    limit: { value: threshold, side: alert?.below ? "below" : "above" },
  });
  // A rate is from 0% to 100%. Any other metric has no scale without a reading.
  return picture.kind === "plain"
    ? { ...picture, limit: unit === "ratio" ? Math.min(1, Math.max(0, threshold)) : NO_SCALE }
    : picture;
}

/** The height of the picture over a limit, as a share of the limit. */
const HEADROOM = 1.3;

/** Where a limit stands when nothing says how high it is. */
const NO_SCALE = 0.6;

function ofValues(
  values: readonly (number | null)[] | undefined,
  { unit, limit = null }: { unit?: string; limit?: HillsLimit | null },
): CardPicture {
  if (!values) return PLAIN;
  // For a rate or a score, a time with no reading is not a zero; nor where a low value is the alarm.
  const gaps = unit === "ratio" || unit === "score" || limit?.side === "below" ? "stop" : "fall";
  // The times before the first reading and after the last one say nothing: today has none yet.
  const first = values.findIndex((value) => value !== null);
  const last = values.findLastIndex((value) => value !== null);
  const drawn = values.slice(first, last + 1);
  const some = gaps === "stop" ? drawn.length > 0 : drawn.some((value) => (value ?? 0) > 0);
  if (first < 0 || !some) return PLAIN;
  // Under a limit that nothing reached there is room over it, but no rate is over 100%.
  const over = (limit?.value ?? 0) * HEADROOM;
  const max = Math.max(
    unit === "ratio" ? Math.min(1, over) : over,
    ...drawn.map((value) => value ?? 0),
  );
  return { kind: "hills", values: drawn, max: max > 0 ? max : 1, limit, gaps };
}

/**
 * The steps of the run without the run itself, which is as long as all of them; with more than one
 * root, none of them is the run. The picture is about the steps that failed, or the one that took
 * most of the time.
 */
function ofRun({ steps, slowest }: Data<"run">): CardPicture {
  const inner = steps.filter(({ depth }) => depth > 0);
  const shown = inner.length > 0 && steps.length - inner.length === 1 ? inner : steps;
  const failed = shown.some((step) => step.failed);
  const longest = shown.findIndex(
    (step) => step.name === slowest?.name && step.durationMs === slowest.durationMs,
  );
  return {
    kind: "tunnel",
    steps: shown.map((step, index) => ({
      from: step.offsetRatio,
      to: step.offsetRatio + step.durationRatio,
      marked: failed ? step.failed : index === longest,
    })),
  };
}
