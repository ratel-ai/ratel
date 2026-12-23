import type { RqlTableName } from "./catalog";
import { type CheckedExpr, type CheckedSelect, hasKind, isGrouping } from "./check";

/**
 * What the rows of a checked query are, for a table that shows them: one trace, session or span
 * each (`entity`), and for each output column the page its value opens and its unit. It is read
 * from the checked tree, so an output name alone never makes a link: `service_name as trace_id` is
 * text. Positions are those of a row.
 */

export type RqlUnit = "duration" | "cost";

/** The page a value opens. A span opens inside its trace: `trace` is the column of that id. */
export type RqlLink = { to: "trace" } | { to: "session" } | { to: "span"; trace: number };

export interface RqlResultColumn {
  link?: RqlLink;
  /** Milliseconds or US dollars. Absent: the RQL type says all there is. */
  unit?: RqlUnit;
  /** The column of the table, when the output is that column under its own name. */
  source?: string;
}

export type RqlEntity =
  | { kind: "trace"; id: number }
  | { kind: "session"; id: number }
  | { kind: "span"; traceId: number; spanId: number };

export interface RqlResultShape {
  table: RqlTableName;
  /** Null when a row is not one trace, session or span, or its id is not selected. */
  entity: RqlEntity | null;
  /** In the order of a row. */
  columns: RqlResultColumn[];
}

/** What one row of a table is. A row of the other tables has no page of its own. */
const RECORDS: Partial<Record<RqlTableName, RqlEntity["kind"]>> = {
  traces: "trace",
  sessions: "session",
  events: "span",
  tool_calls: "span",
};

export function resultShape(select: CheckedSelect): RqlResultShape {
  const sources = select.items.map(({ expr }) => sourceColumn(expr, select));
  const trace = sources.indexOf("trace_id");
  const columns = select.items.map(({ expr, name }, index): RqlResultColumn => {
    const source = sources[index];
    const link = linkOf(source, trace);
    const unit = unitOf(expr, select);
    return {
      ...(link ? { link } : {}),
      ...(unit ? { unit } : {}),
      ...(source !== undefined && source === name ? { source } : {}),
    };
  });
  return { table: select.table.name, entity: entityOf(select, sources), columns };
}

function entityOf(select: CheckedSelect, sources: readonly (string | undefined)[]) {
  const kind = recordOf(select);
  const at = (name: string) => sources.indexOf(name);
  if (kind === "span") {
    const [traceId, spanId] = [at("trace_id"), at("span_id")];
    return traceId < 0 || spanId < 0 ? null : ({ kind, traceId, spanId } as const);
  }
  if (!kind) return null;
  const id = at(kind === "trace" ? "trace_id" : "session_id");
  return id < 0 ? null : ({ kind, id } as const);
}

/** What one row of a select is: the record of its table, unless the select groups or repeats it. */
function recordOf(select: CheckedSelect): RqlEntity["kind"] | undefined {
  const { table, items, where, orderBy } = select;
  if (isGrouping(select) || hasKind([items, where, orderBy], "each")) return undefined;
  return table.grain === "derived" ? recordOf(table.inner) : RECORDS[table.name];
}

/** The column of the catalog an expression reads as it is, through a subquery in FROM. */
function sourceColumn(expr: CheckedExpr, select: CheckedSelect): string | undefined {
  if (expr.kind !== "column") return undefined;
  if (select.table.grain !== "derived") return expr.name;
  const inner = innerItem(expr.name, select);
  return inner && sourceColumn(inner.expr, inner.select);
}

function innerItem(name: string, { table }: CheckedSelect) {
  if (table.grain !== "derived") return undefined;
  const item = table.inner.items.find((inner) => inner.name === name);
  return item && { expr: item.expr, select: table.inner };
}

function linkOf(source: string | undefined, trace: number): RqlLink | undefined {
  if (source === "trace_id") return { to: "trace" };
  if (source === "session_id") return { to: "session" };
  if (source === "span_id" && trace >= 0) return { to: "span", trace };
  return undefined;
}

/**
 * The unit of a value: that of the column it reads, kept by what gives a value of the same
 * measure. A product or a quotient has another unit (`duration_ms / 1000` is seconds), so none.
 */
function unitOf(expr: CheckedExpr, select: CheckedSelect): RqlUnit | undefined {
  switch (expr.kind) {
    case "column": {
      const inner = innerItem(expr.name, select);
      if (inner) return unitOf(inner.expr, inner.select);
      if (expr.name.endsWith("_ms")) return "duration";
      return expr.name.endsWith("cost_usd") ? "cost" : undefined;
    }
    case "aggregate":
      return expr.fn === "count" ? undefined : unitOf(expr.arg, select);
    case "percentile":
    case "window":
      return unitOf(expr.arg, select);
    case "pick":
      return unitOf(expr.value, select);
    case "coalesce":
      return sameUnit(expr.args, select);
    case "unary":
      return expr.op === "-" ? unitOf(expr.operand, select) : undefined;
    case "binary":
      return expr.op === "+" || expr.op === "-"
        ? sameUnit([expr.left, expr.right], select)
        : undefined;
    default:
      return undefined;
  }
}

/** The one unit of these values; a literal takes the unit of the others. */
function sameUnit(exprs: readonly CheckedExpr[], select: CheckedSelect): RqlUnit | undefined {
  const units = exprs.filter(({ kind }) => kind !== "param").map((expr) => unitOf(expr, select));
  return units.every((unit) => unit === units[0]) ? units[0] : undefined;
}
