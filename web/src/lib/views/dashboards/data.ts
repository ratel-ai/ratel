import { isGrouped, parseQuery, type Query } from "@/lib/contracts/query";
import {
  type BoundReadDb,
  supplementaryReadTimeoutMs,
  withStatementTimeout,
} from "@/lib/platform/db/statement-timeout";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import type { QueryScope, SqlScope } from "@/lib/synthesis/metrics/catalog";
import { type GroupedResult, runGrouped, topGroupValues } from "@/lib/synthesis/metrics/groups";
import { QueryError, runQuery } from "@/lib/synthesis/metrics/query";
import { textToRun } from "@/lib/views/dashboards/metric-rql";
import type {
  BrokenWidget,
  Widget,
  WidgetInput,
  WidgetRefusal,
  WidgetResult,
} from "@/lib/views/dashboards/types";
import { isMetricChart } from "@/lib/views/dashboards/widget";
// What these modules own is read through what they register.
import "@/lib/views/scorers/metrics";
import "@/lib/views/dashboards/clusters";
import "@/lib/synthesis/rql/query";
import { RQL_LIMITS } from "@/lib/synthesis/rql/compile";

/** Widgets read at once: a full dashboard must not take the whole connection pool. */
const CONCURRENCY = 4;
/** Widgets of kind sql read at once: no more than the console's RQL gate gives one project. */
const SQL_CONCURRENCY = RQL_LIMITS.parallelConsoleQueriesPerProject;

type Load = (
  projectId: string,
  widget: WidgetInput,
  scope: SqlScope,
) => Promise<WidgetResult | null>;

/**
 * One widget's numbers, bounded, or null when the read failed. A query of kind sql runs on the
 * read-only RQL path with its own limits, under the page's filter like the other kinds, and a refusal of RQL (a
 * compile or a run error) comes back as the message and the fix, for the person to correct.
 */
export const loadWidget = (
  projectId: string,
  widget: WidgetInput,
  scope: SqlScope,
  /** Another database than the pool's, in tests. */
  db?: BoundReadDb,
): Promise<WidgetResult | null> =>
  widget.query.kind === "sql"
    ? loadSqlWidget(
        projectId,
        // A text of the form follows the window, as the form did.
        {
          ...widget.query,
          text: isMetricChart(widget.chart)
            ? textToRun(widget.query, widget.chart, scope)
            : widget.query.text,
        },
        scope,
        db,
      )
    : loadOrFallback<WidgetResult | null>({
        operation: "dashboard_widget",
        distinctId: `project:${projectId}`,
        fallback: null,
        load: () =>
          isGrouped(widget.query)
            ? runGroupedQuery(projectId, widget.query, scope, { db }).catch(refusedOrThrow)
            : withStatementTimeout(
                // A filter on a property that is not indexed says so, as on a widget of kind sql.
                (db) => runQuery(projectId, widget.query, scope, db).catch(refusedOrThrow),
                { operation: "dashboard_widget", timeoutMs: supplementaryReadTimeoutMs(), db },
              ),
      });

/**
 * A query with a group-by (RTL-398): the values of the most traces, then the query of each value,
 * every read under the widget's timeout of its own, and the small queries of the project through
 * the gate of `runGrouped`. A value whose read fails shows no numbers; the others still do. A
 * refusal of the query (a property that is not indexed) is thrown, as `runQuery` throws it.
 */
export function runGroupedQuery(
  projectId: string,
  query: Query,
  scope: QueryScope,
  {
    operation = "dashboard_widget",
    db,
  }: {
    /** Who reads, in the logs and the timeout's span. */
    operation?: string;
    /** Another database than the pool's, in tests. */
    db?: BoundReadDb;
  } = {},
): Promise<GroupedResult> {
  const bounded = { operation, timeoutMs: supplementaryReadTimeoutMs(), db };
  return runGrouped(projectId, query, {
    values: () =>
      withStatementTimeout((db) => topGroupValues(projectId, query, scope, db), bounded),
    run: (small) =>
      loadOrFallback({
        operation,
        distinctId: `project:${projectId}`,
        fallback: null,
        load: () =>
          withStatementTimeout(
            // A query with a group-by is never RQL text: there is no captured text to allow.
            (db) => runQuery(projectId, small, { ...scope, content: "withheld" }, db),
            bounded,
          ),
      }),
  });
}

/** The refusal of a query the person can fix (its code and the fix); any other error goes on. */
function refusedOrThrow(error: unknown): WidgetRefusal {
  if (error instanceof QueryError && error.detail)
    return { kind: "refused", message: error.message, ...error.detail };
  throw error;
}

/** Every widget's numbers, in order. One that is broken, failed or waits for a scorer is null. */
export async function loadWidgets(
  projectId: string,
  widgets: readonly (
    | (WidgetInput & Pick<Widget, "missingScorer">)
    | Pick<BrokenWidget, "problem">
  )[],
  scope: SqlScope,
  load: Load = (project, widget, at) => loadWidget(project, widget, at),
): Promise<(WidgetResult | null)[]> {
  const results: (WidgetResult | null)[] = new Array(widgets.length).fill(null);
  const readable = widgets.flatMap((widget, index) => {
    if ("problem" in widget || widget.missingScorer) return [];
    const query = parseQuery(widget.query);
    if (!query.ok) return [];
    return [{ index, widget, sql: query.query.kind === "sql" }];
  });
  // Kind sql in its own lane, as wide as the RQL gate: a second reader waits for places, not fails.
  const lane = async (items: typeof readable, width: number) => {
    let next = 0;
    const worker = async () => {
      while (next < items.length) {
        const { index, widget } = items[next++];
        results[index] = await load(projectId, widget, scope);
      }
    };
    await Promise.all(Array.from({ length: width }, worker));
  };
  await Promise.all([
    lane(
      readable.filter((item) => !item.sql),
      CONCURRENCY,
    ),
    lane(
      readable.filter((item) => item.sql),
      SQL_CONCURRENCY,
    ),
  ]);
  return results;
}

/**
 * Every widget's numbers as a promise of its own, in order, read through the same lanes as
 * `loadWidgets`: each settles when its own read ends, so a page streams one widget without
 * waiting for the others. One that is not read (broken, waits for a scorer) settles with the rest.
 */
export function loadEachWidget(
  projectId: string,
  widgets: Parameters<typeof loadWidgets>[1],
  scope: SqlScope,
  load: Load = (project, widget, at) => loadWidget(project, widget, at),
): Promise<WidgetResult | null>[] {
  const each = widgets.map(() => Promise.withResolvers<WidgetResult | null>());
  const indexOf = new Map<object, number>(widgets.map((widget, index) => [widget, index]));
  void loadWidgets(projectId, widgets, scope, async (project, widget, at) => {
    const result = await load(project, widget, at);
    each[indexOf.get(widget) ?? -1]?.resolve(result);
    return result;
  }).then(
    (results) => {
      results.forEach((result, index) => {
        each[index].resolve(result);
      });
    },
    (error: unknown) => {
      for (const { reject } of each) reject(error);
    },
  );
  // A widget the page does not draw (the filters are refused, one widget is open) is never awaited.
  for (const { promise } of each) promise.catch(() => {});
  return each.map(({ promise }) => promise);
}

async function loadSqlWidget(
  projectId: string,
  query: Extract<WidgetInput["query"], { kind: "sql" }>,
  scope: SqlScope,
  db: BoundReadDb | undefined,
): Promise<WidgetResult | null> {
  try {
    // The runner of kind sql reads through the RQL pool: `db` is only the contract's argument.
    // A console run reads the whole range of the page, as a metric widget does.
    return await runQuery(projectId, query, scope, db);
  } catch (error) {
    if (error instanceof QueryError && error.detail)
      return { kind: "refused", message: error.message, ...error.detail };
    return loadOrFallback<null>({
      operation: "dashboard_widget",
      distinctId: `project:${projectId}`,
      fallback: null,
      load: () => Promise.reject(error),
    });
  }
}
