import type { SqlResult } from "@/lib/synthesis/metrics/query";
import type { RqlEntity, RqlLink } from "@/lib/synthesis/rql/domain/result-shape";
import type { RecordsRequest } from "@/lib/views/traces/records";

/**
 * The rows of an RQL query as a table of the console: their order, where an id links, and how the
 * columns of the query meet the columns of the Traces lists. Pure and safe for the browser. The
 * query is the authority: a sort is of the rows it returned, and no selected value is left out.
 */

/** A row with its place in the result, which is its key: no column of a query has to be unique. */
export interface ResultRow {
  index: number;
  cells: readonly unknown[];
}

/** A column by its position: two columns can have one name. */
export interface ResultSort {
  column: number;
  direction: "asc" | "desc";
}

type Columns = SqlResult["columns"];

/**
 * The column of the Traces list that shows the same value, by the column of the RQL table, for
 * each record. A value that only looks like the list's (a session's `trace_count` is the traces of
 * the window, the list's turns are of the whole session) is not here: it shows beside.
 */
const SAME_VALUE: Readonly<Record<RqlEntity["kind"], Readonly<Record<string, string>>>> = {
  trace: { started_at: "started", duration_ms: "duration", tools: "tools", cost_usd: "cost" },
  session: { cost_usd: "cost" },
  span: { started_at: "started", duration_ms: "duration", cost_usd: "cost" },
};

/** Where each column of the query shows in the table of its records. */
export interface RecordLayout {
  /** The column with the id of the record: for a span, the id of its trace. */
  id: number;
  /** The columns of the query that fill a column of the Traces list, by its id. */
  standard: Readonly<Record<string, number>>;
  /** The others, in the order of the query. */
  extra: number[];
}

export function resultRows(result: Pick<SqlResult, "rows">): ResultRow[] {
  return result.rows.map((cells, index) => ({ index, cells }));
}

/** The rows in the order of the sort; null is the order of the query. A row with no value is last. */
export function sortedRows<Row extends ResultRow>(
  rows: readonly Row[],
  sort: ResultSort | null,
  columns: Columns,
): readonly Row[] {
  if (!sort) return rows;
  const { column, direction } = sort;
  const compare = comparator(columns[column]?.type);
  const sign = direction === "asc" ? 1 : -1;
  return rows.toSorted((a, b) => {
    const [left, right] = [a.cells[column] ?? null, b.cells[column] ?? null];
    if (left === null || right === null)
      return Number(left === null) - Number(right === null) || a.index - b.index;
    return sign * compare(left, right) || a.index - b.index;
  });
}

/** A click on a header: its first direction, the other one, then the order of the query again. */
export function nextSort(
  current: ResultSort | null,
  column: number,
  first: ResultSort["direction"],
): ResultSort | null {
  if (current?.column !== column) return { column, direction: first };
  if (current.direction !== first) return null;
  return { column, direction: first === "asc" ? "desc" : "asc" };
}

/** The page a cell opens, or null: no link, or an id the row has not. */
export function cellHref(
  projectId: string,
  link: RqlLink | undefined,
  cells: readonly unknown[],
  column: number,
): string | null {
  const id = idAt(cells, column);
  if (!link || id === null) return null;
  const project = `/project/${encodeURIComponent(projectId)}`;
  switch (link.to) {
    case "trace":
      return `${project}/traces/${encodeURIComponent(id)}`;
    case "session":
      return `${project}/sessions/${encodeURIComponent(id)}`;
    case "span": {
      const trace = idAt(cells, link.trace);
      return (
        trace && `${project}/traces/${encodeURIComponent(trace)}?span=${encodeURIComponent(id)}`
      );
    }
  }
}

/** Null when the rows are not one record each. */
export function recordLayout({ columns, shape }: SqlResult): RecordLayout | null {
  if (!shape?.entity) return null;
  const { entity } = shape;
  const id = entity.kind === "span" ? entity.traceId : entity.id;
  const standard: Record<string, number> = {};
  const extra: number[] = [];
  for (const index of columns.keys()) {
    if (index === id) continue;
    const same = SAME_VALUE[entity.kind][shape.columns[index]?.source ?? ""];
    if (same === undefined || same in standard) extra.push(index);
    else standard[same] = index;
  }
  return { id, standard, extra };
}

/** The records of these rows, each named once, or null when no row has its id. */
export function recordsRequest(
  entity: RqlEntity,
  rows: readonly ResultRow[],
): RecordsRequest | null {
  const named = new Map<string, readonly unknown[]>();
  for (const { cells } of rows) {
    const key = recordKey(entity, cells);
    if (key !== null) named.set(key, cells);
  }
  if (named.size === 0) return null;
  const cells = [...named.values()];
  return entity.kind === "span"
    ? {
        kind: entity.kind,
        keys: cells.map((row) => ({
          traceId: row[entity.traceId] as string,
          spanId: row[entity.spanId] as string,
        })),
      }
    : { kind: entity.kind, ids: cells.map((row) => row[entity.id] as string) };
}

/** What names the record of a row, or null when the row has no id. */
export function recordKey(entity: RqlEntity, cells: readonly unknown[]): string | null {
  if (entity.kind !== "span") return idAt(cells, entity.id);
  const [traceId, spanId] = [idAt(cells, entity.traceId), idAt(cells, entity.spanId)];
  return traceId === null || spanId === null ? null : spanRecordKey({ traceId, spanId });
}

/** A span id can repeat in another trace. */
export function spanRecordKey(span: { traceId: string; spanId: string }): string {
  return JSON.stringify([span.traceId, span.spanId]);
}

function idAt(cells: readonly unknown[], column: number): string | null {
  const value = cells[column];
  return typeof value === "string" && value !== "" ? value : null;
}

const TEXT = new Intl.Collator("en", { numeric: true });

function comparator(type: string | undefined): (a: unknown, b: unknown) => number {
  switch (type) {
    case "number":
    case "integer":
    case "boolean":
      return (a, b) => Number(a) - Number(b);
    case "timestamp":
      return (a, b) => Date.parse(String(a)) - Date.parse(String(b));
    default:
      return (a, b) => TEXT.compare(textOf(a), textOf(b));
  }
}

/** A list by its items, in order; a map by its JSON. A long one is text already, cut by RQL. */
function textOf(value: unknown): string {
  if (Array.isArray(value)) return value.join("\n");
  return typeof value === "string" ? value : JSON.stringify(value);
}
