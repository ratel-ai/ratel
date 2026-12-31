import { compileRql, type RqlCompileResult } from "@/lib/synthesis/rql/compile";
import type { ParseWidgetOptions } from "@/lib/views/dashboards/parse-widget";
import { chartChoices, defaultChart } from "@/lib/views/dashboards/sql-chart";
import { MAX_WIDGETS, type MetricChartKind } from "@/lib/views/dashboards/types";

/**
 * The charts older RQL widgets (chart `sql`) drew: a line when its rows have one time column and
 * numbers, else a table. Read from the compiled columns, so no query runs. Server only: it takes
 * the compiler.
 *
 * `raw` is what is about to be read: a widget, a list of widgets, or a document with `widgets`.
 * Each text of an older widget there is compiled first, one after another, for `project`; the
 * read then takes the chart of each text with no compile (`parseWidget`'s `sqlChart`). A text that
 * no longer compiles, or that is not found, is a table, and shows its refusal.
 *
 * A parser that cannot read now (`rql_busy`, `parser_unavailable`) says nothing of the text: a
 * read shows a table, and a read `forWrite` throws `LegacyChartsUnread`, so that a save never
 * stores a table in place of the chart.
 */
export async function legacySqlCharts(
  raw: unknown,
  project?: string,
  {
    forWrite = false,
    compile = compileRql,
  }: { forWrite?: boolean; compile?: typeof compileRql } = {},
): Promise<Required<ParseWidgetOptions>> {
  const charts = new Map<string, MetricChartKind>();
  for (const text of legacyTexts(raw)) {
    const compiled = await compile(text, {
      now: new Date(),
      console: true,
      // The columns alone: no query runs here. The read of the widget checks its reader.
      content: "allowed",
      properties: "any",
      ...(project ? { project } : {}),
    });
    if (forWrite && unreadNow(compiled)) throw new LegacyChartsUnread(compiled.error.fix);
    charts.set(
      text,
      compiled.ok ? defaultChart(chartChoices({ columns: compiled.columns })) : "table",
    );
  }
  return { sqlChart: (text) => charts.get(text) ?? "table" };
}

/** A change of a dashboard with an older widget, when RQL cannot read its text now. */
export class LegacyChartsUnread extends Error {
  constructor(fix: string) {
    super(`RQL cannot read an older widget of this dashboard now. ${fix}`.trim());
  }
}

function unreadNow(
  compiled: RqlCompileResult,
): compiled is Extract<RqlCompileResult, { ok: false }> {
  return (
    !compiled.ok &&
    (compiled.error.code === "rql_busy" || compiled.error.code === "parser_unavailable")
  );
}

/** The texts of the older RQL widgets in `raw`, each once, at most one dashboard's worth. */
function legacyTexts(raw: unknown): string[] {
  const widgets = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw.widgets)
      ? raw.widgets
      : [raw];
  const texts = new Set<string>();
  for (const widget of widgets) {
    if (!isRecord(widget) || widget.chart !== "sql") continue;
    const query = widget.query;
    if (isRecord(query) && query.kind === "sql" && typeof query.text === "string") {
      texts.add(query.text);
    }
    if (texts.size >= MAX_WIDGETS) break;
  }
  return [...texts];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
