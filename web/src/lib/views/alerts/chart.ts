import { existsSync } from "node:fs";
import path from "node:path";
import { Resvg } from "@resvg/resvg-js";
import type { MetricForm } from "@/lib/contracts/query";
import { getLogger } from "@/lib/platform/logger";
import { type MetricsDb, QueryError, runQuery } from "@/lib/synthesis/metrics/query";
import {
  type ChartFrame,
  type ChartPoint,
  chartFrame,
  chartPoints,
  chartScene,
  sceneSvg,
  spanText,
} from "@/lib/views/alerts/chart-scene";
import { measuredText, unitOf } from "@/lib/views/alerts/format";
import type { AlertNotice } from "@/lib/views/alerts/notifier";
import { ruleContent } from "@/lib/views/alerts/sql-value";
import { formQuery, metricAsRql } from "@/lib/views/dashboards/metric-rql";
import { queryName } from "@/lib/views/dashboards/widget";
// Kind sql runs through the seam this module registers.
import "@/lib/synthesis/rql/query";

/** The picture of a fired rule's metric, as a file for Slack. */
export interface AlertChartImage {
  png: Uint8Array;
  filename: string;
  /** The file's title in Slack. */
  title: string;
  /** What a screen reader says of the picture. */
  altText: string;
}

export interface AlertChartDeps {
  /** The buckets of the form's metric in the frame, by their start; null when the read failed. */
  series(projectId: string, form: MetricForm, frame: ChartFrame): Promise<ChartPoint[] | null>;
  render(svg: string): Uint8Array;
  /** The longest wait for the series: the delivery step must go on. */
  timeoutMs: number;
}

/** The series read waits this long at most: the alert path's own timeout, and a margin. */
const SERIES_TIMEOUT_MS = 3_000;
/** Twice as dense as the scene, so the picture stays sharp on a dense screen. */
const SCALE = 2;
const TIMED_OUT = Symbol("timed out");
/**
 * Geist of `@ratel/brand`, from web/: the folder of `next dev`, of the tests and of the image's
 * `server.js`. The build copies the files into the image (`outputFileTracingIncludes`).
 */
const FONT_FILES = ["Geist-Regular.ttf", "Geist-SemiBold.ttf"].map((file) =>
  path.join(process.cwd(), "..", "packages", "brand", "assets", "fonts", file),
);

/** Kind sql reads through the RQL pool: the primary database is never asked. */
const RQL_ONLY = {
  execute: () => Promise.reject(new Error("a query of kind sql reads through the RQL pool")),
} as unknown as MetricsDb;

const logger = getLogger("alerts/chart");

/**
 * The chart of a fired rule of the metric form: its metric over six windows before the fire (an
 * hour at least, a day at most), the threshold and the fire point. Null for a recovery, for RQL
 * text (it has no unit and no series), and when the read is slow or fails or the render fails:
 * the message goes without it. Never throws.
 */
export async function alertChartImage(
  notice: AlertNotice,
  deps: AlertChartDeps = defaultDeps(),
): Promise<AlertChartImage | null> {
  const form = notice.query?.form;
  if (notice.kind !== "fire" || !notice.query || !form) return null;
  const frame = chartFrame(notice.windowMinutes, notice.at);
  try {
    const buckets = await withDeadline(deps.series(notice.projectId, form, frame), deps.timeoutMs);
    if (buckets === TIMED_OUT || buckets === null) {
      logger.warn(
        { rule_id: notice.ruleId, reason: buckets === null ? "read_failed" : "timeout" },
        "alert chart skipped",
      );
      return null;
    }
    const unit = unitOf(notice.query);
    const name = queryName(notice.query);
    const scene = chartScene({
      title: name,
      frame,
      points: chartPoints(buckets, frame, form.measures[0].aggregation),
      threshold: notice.threshold,
      fire: { at: notice.at, value: notice.value },
      unit,
    });
    const fired =
      notice.value === null ? "It fired" : `It fired at ${measuredText(notice.value, unit)}`;
    return {
      png: deps.render(sceneSvg(scene)),
      filename: `alert-${notice.ruleId}.png`,
      title: scene.title,
      altText: `${name} over the last ${spanText(frame)}, with the threshold ${measuredText(notice.threshold, unit)}. ${fired} at ${notice.at.toISOString().slice(11, 16)} UTC.`,
    };
  } catch (error) {
    // The type only: an error of the read can hold the query.
    logger.warn(
      { rule_id: notice.ruleId, error: error instanceof Error ? error.name : "unknown" },
      "alert chart failed",
    );
    return null;
  }
}

/**
 * The buckets of a rule of the form, of `frame.stepMinutes` each, from `frame.readSince` to the
 * fire, by their start: the chart of its Slack message. It reads on the reserved alert path, as the
 * evaluator does (its gate and its timeout), by the start of a trace, as the form's chart does. Null
 * when RQL refused it.
 */
export async function loadAlertSeries(
  projectId: string,
  form: MetricForm,
  frame: ChartFrame,
  /** Where the project's content reading is read: the primary database by default. */
  db?: Parameters<typeof ruleContent>[1],
): Promise<ChartPoint[] | null> {
  const query = {
    ...formQuery(form, "line", "hour"),
    text: metricAsRql(form, "line", "hour", { stepMinutes: frame.stepMinutes }),
  };
  try {
    const { columns, rows } = await runQuery(
      projectId,
      query,
      {
        since: frame.readSince,
        until: frame.until,
        purpose: "alert",
        content: await ruleContent(projectId, db),
      },
      RQL_ONLY,
    );
    const at = columns.findIndex(({ name }) => name === "bucket");
    const value = columns.findIndex(({ name }) => name === "value");
    if (at === -1 || value === -1) return null;
    return rows.flatMap((row) => {
      const start = Date.parse(String(row[at]));
      if (Number.isNaN(start)) return [];
      return { at: new Date(start), value: typeof row[value] === "number" ? row[value] : null };
    });
  } catch (error) {
    if (error instanceof QueryError) return null;
    throw error;
  }
}

/**
 * An SVG as a PNG, with Geist: a server image has no system fonts. Throws without the font files,
 * so a chart never goes out without its labels.
 */
export function renderChartPng(svg: string): Uint8Array {
  const missing = FONT_FILES.find((file) => !existsSync(file));
  if (missing) throw new Error(`no font file ${path.basename(missing)}`);
  const resvg = new Resvg(svg, {
    fitTo: { mode: "zoom", value: SCALE },
    font: { loadSystemFonts: false, fontFiles: FONT_FILES, defaultFontFamily: "Geist" },
  });
  return resvg.render().asPng();
}

/** The value, or `TIMED_OUT` when it takes longer than `ms`. The read itself goes on. */
async function withDeadline<T>(value: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms);
  });
  try {
    return await Promise.race([value, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

function defaultDeps(): AlertChartDeps {
  return { series: loadAlertSeries, render: renderChartPng, timeoutMs: SERIES_TIMEOUT_MS };
}
