import { getMetric } from "@/lib/synthesis/metrics/catalog";
import { rangeWindow } from "@/lib/views/dashboards/links";
import { formAsMetric } from "@/lib/views/dashboards/sql-chart";
import type { CardEvidenceData } from "../card-evidence";
import { drawnFromCard, hasPicture, liveTrend } from "../card-paper";
import type { NeedsYouCard } from "../needs-you";
import type { BladesRun } from "./blades";
import type { HillsLimit } from "./hills";
import type { RingCase } from "./ring";
import type { TunnelStep } from "./tunnel";

/**
 * What the picture of a card draws, from the card and what the project's data says of it. Pure. The
 * picture has only what is there: data that cannot be drawn, or a read that failed, is a calm plain.
 */

export type CardPicture =
  | { kind: "ring"; cases: RingCase[]; passed: number }
  | { kind: "hills"; values: (number | null)[]; limit: HillsLimit | null }
  | { kind: "tunnel"; steps: TunnelStep[] }
  | { kind: "blades"; runs: BladesRun[] }
  /** Nothing to draw where a picture was to come. */
  | { kind: "plain" };

type PictureCard = Parameters<typeof hasPicture>[0];
type Data<K extends CardEvidenceData["kind"]> = Extract<CardEvidenceData, { kind: K }>;

/** Null for a card with no picture. `data` is null when the read gave nothing. */
export function cardPicture(card: PictureCard, data: CardEvidenceData | null): CardPicture | null {
  if (!hasPicture(card)) return null;
  if (card.fix && drawnFromCard(card)) return ofFix(card.fix);
  switch (data?.kind) {
    case "chart":
      return ofValues(overTime(data)?.result.series[0]?.values, null);
    case "alert":
      return ofValues(data.chart?.result.series[0]?.values, {
        value: data.threshold,
        side: sideOf(card),
      });
    case "run":
      return ofRun(data);
    case "runs":
      return { kind: "blades", runs: data.runs };
    case "eval":
      return ofCounts({ passed: data.counts.pass, total: data.counts.pass + data.counts.fail });
    default:
      return { kind: "plain" };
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
  if (fix.eval?.total) {
    const { after, total, fixed } = fix.eval;
    return ofCounts({ passed: after, total, fixed: fixed ?? 0 });
  }
  return ofValues(liveTrend(fix) ?? undefined, null);
}

/** The cases in the order fixed, pass, fail: how many there are of each is what the ring says. */
function ofCounts({
  passed,
  total,
  fixed = 0,
}: {
  passed: number;
  total: number;
  fixed?: number;
}): CardPicture {
  if (total <= 0) return { kind: "plain" };
  const helped = Math.min(fixed, passed);
  const cases = Array.from(
    { length: total },
    (_, index): RingCase => (index < helped ? "fixed" : index < passed ? "pass" : "fail"),
  );
  return { kind: "ring", cases, passed };
}

function ofValues(
  values: readonly (number | null)[] | undefined,
  limit: HillsLimit | null,
): CardPicture {
  if (!values || values.length < 2 || !values.some((value) => (value ?? 0) > 0)) {
    return { kind: "plain" };
  }
  // The times before the first reading and after the last one say nothing: today has none yet.
  const first = values.findIndex((value) => value !== null);
  const last = values.findLastIndex((value) => value !== null);
  if (last - first < 1) return { kind: "plain" };
  return { kind: "hills", values: values.slice(first, last + 1), limit };
}

/**
 * The steps of the run without the run itself, which is as long as all of them. The picture is about
 * the steps that failed, or the one that took most of the time.
 */
function ofRun({ steps, slowest }: Data<"run">): CardPicture {
  const inner = steps.length > 1 ? steps.filter(({ depth }) => depth > 0) : steps;
  const shown = inner.length > 0 ? inner : steps;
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

function sideOf(card: PictureCard): HillsLimit["side"] {
  const alert = card.action?.params.alert as { operator?: unknown } | undefined;
  return alert?.operator === "below" ? "below" : "above";
}
