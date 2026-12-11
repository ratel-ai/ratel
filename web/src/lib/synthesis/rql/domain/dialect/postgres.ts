import type { BinaryOp, UnaryOp } from "../ast";
import type { RqlTable } from "../catalog";
import type { CheckedExpr, CheckedOrder, CheckedSelect, ParamType, ParamValue } from "../check";
import { pageFilterConditions, pageFilterListValues, type RqlPageFilter } from "../page-filter";
import type { RqlWindow } from "../window";

/**
 * The rewrite: prints Postgres SQL from the checked tree. Each name in the SQL comes from the
 * catalog, each value is a bound parameter, and each output column is `cN`. No text of the query
 * reaches the SQL.
 */

export interface RewrittenSql {
  sql: string;
  params: ParamValue[];
  /** The index in `params` of the LIMIT. No literal shares it, so a runner may change it alone. */
  limitParam: number;
}

export const RQL_SCHEMA = "rql";
/** The alias of a subquery in FROM: the outer query reads its columns by name. */
const SUBQUERY_ALIAS = "sub";
/** The origin of `time_bucket`: a Monday at midnight UTC, so a day starts at midnight and a week on Monday. */
const BUCKET_ORIGIN = "timestamptz '2000-01-03 00:00:00+00'";

const BINARY_SQL: Readonly<Record<BinaryOp, string>> = {
  AND: "and",
  OR: "or",
  "=": "=",
  "!=": "<>",
  "<": "<",
  "<=": "<=",
  ">": ">",
  ">=": ">=",
  "+": "+",
  "-": "-",
  "*": "*",
  "/": "/",
  LIKE: "like",
  "NOT LIKE": "not like",
  ILIKE: "ilike",
  "NOT ILIKE": "not ilike",
};

const POSTFIX_SQL: Readonly<Partial<Record<UnaryOp, string>>> = {
  "IS NULL": "is null",
  "IS NOT NULL": "is not null",
  "IS TRUE": "is true",
  "IS NOT TRUE": "is not true",
  "IS FALSE": "is false",
  "IS NOT FALSE": "is not false",
};

/**
 * The SQL of a checked select in a window, with `limit` rows at most. The window bounds are
 * always `$1` and `$2`; an equal value with an equal type is one parameter, except the LIMIT,
 * which is always a parameter of its own.
 */
export function rewriteSelect(
  select: CheckedSelect,
  window: RqlWindow,
  limit: number,
  filter: RqlPageFilter = {},
): RewrittenSql {
  const params = new Params();
  // The window bounds are $1 and $2 also when only a subquery reads them.
  params.add(window.from.toISOString(), "timestamptz");
  params.add(window.to.toISOString(), "timestamptz");
  const sql = printSelect(select, params, window, filter, "positions");
  const limitParam = params.addOwn(limit, "bigint");
  return {
    sql: `${sql} limit ${limitParam.placeholder}`,
    params: params.values,
    limitParam: limitParam.index,
  };
}

/**
 * The SQL of a select with no outer LIMIT. Its output columns are `cN` (`positions`) or, in a
 * subquery, their names (`names`), which the outer query reads. A subquery's own LIMIT is kept:
 * `maxLimit` caps the outer result only.
 */
function printSelect(
  select: CheckedSelect,
  params: Params,
  window: RqlWindow,
  filter: RqlPageFilter,
  outputs: "positions" | "names",
): string {
  const lists = eachLists(select);
  const table = select.table;
  // The window and the page filter apply where a table is read: inside a subquery, not around it.
  const scope = [
    ...(table.grain === "derived" ? [] : [windowCondition(table, params, window)]),
    ...(table.grain === "derived" ? [] : pageFilterCondition(table, params, filter)),
    ...lists.flatMap((column) => eachFilterConditions(column, params, filter)),
  ];
  // In a subquery the outputs have their names: an alias in ORDER BY or GROUP BY prints its name.
  const names = outputs === "names" ? select.items.map((item) => item.name) : undefined;
  const print = (expr: CheckedExpr) => printExpr(expr, params, names);

  const items = select.items.map(
    (item, i) => `${print(item.expr)} as ${outputs === "names" ? quote(item.name) : outputName(i)}`,
  );
  const parts = [`select ${select.distinct ? "distinct " : ""}${items.join(", ")}`];
  const where = (conditions: string[]) => {
    const all = [...conditions, ...(select.where ? [print(select.where)] : [])];
    if (all.length > 0) parts.push(`where ${all.join(" and ")}`);
  };
  if (table.grain === "derived") {
    const inner = printSelect(table.inner, params, window, filter, "names");
    const innerLimit =
      table.inner.limit === undefined ? "" : ` limit ${params.add(table.inner.limit, "bigint")}`;
    parts.push(
      `from ${[`(${inner}${innerLimit}) as ${quote(SUBQUERY_ALIAS)}`, ...lists.map(eachJoin)].join(" ")}`,
    );
    where(scope);
  } else if (table.grain === "rows") {
    parts.push(`from ${[view(table), ...lists.map(eachJoin)].join(" ")}`);
    where(scope);
  } else {
    parts.push(`from (${totalsQuery(table, scope.join(" and "))}) as ${quote(table.name)}`);
    where([]);
  }
  if (select.groupBy.length > 0) {
    // Postgres reads a GROUP BY name as an input column first: a subquery groups by the expression.
    const key = (expr: CheckedExpr) =>
      names && expr.kind === "output" ? print(select.items[expr.index].expr) : print(expr);
    parts.push(`group by ${select.groupBy.map(key).join(", ")}`);
  }
  if (select.having) parts.push(`having ${print(select.having)}`);
  if (select.orderBy.length > 0) {
    parts.push(
      `order by ${select.orderBy.map((order) => printOrder(order, params, names)).join(", ")}`,
    );
  }
  return parts.join(" ");
}

function printOrder(order: CheckedOrder, params: Params, names?: readonly string[]): string {
  return `${printExpr(order.expr, params, names)}${order.direction ? ` ${order.direction}` : ""}${order.nulls ? ` nulls ${order.nulls}` : ""}`;
}

/** The bound parameters of one query. */
class Params {
  readonly values: ParamValue[] = [];
  private readonly placeholders = new Map<string, string>();

  add(value: ParamValue, type: ParamType): string {
    const key = `${type}:${typeof value}:${String(value)}`;
    const known = this.placeholders.get(key);
    if (known) return known;
    const { placeholder } = this.addOwn(value, type);
    this.placeholders.set(key, placeholder);
    return placeholder;
  }

  /** A parameter no other value shares, and its index in `values`. */
  addOwn(value: ParamValue, type: ParamType): { placeholder: string; index: number } {
    this.values.push(value);
    return { placeholder: `$${this.values.length}::${type}`, index: this.values.length - 1 };
  }
}

function windowCondition(table: RqlTable, params: Params, window: RqlWindow): string {
  const column = quote(
    window.by === "known" ? (table.knownColumn ?? table.timeColumn) : table.timeColumn,
  );
  const from = params.add(window.from.toISOString(), "timestamptz");
  const to = params.add(window.to.toISOString(), "timestamptz");
  return `${column} >= ${from} and ${column} < ${to}`;
}

/**
 * The page filter on a table: on `traces` its own columns; on the other tables the trace of each
 * row (`trace_id`), so every part applies everywhere, as the metric form filters on the trace's
 * summary. On `sessions` and `users` it narrows the trace rows before their totals.
 */
function pageFilterCondition(table: RqlTable, params: Params, filter: RqlPageFilter): string[] {
  const param = (value: string | number) =>
    typeof value === "number" ? params.add(value, "double precision") : params.add(value, "text");
  // Each parameter added is sent: a table without traces must add none.
  if (table.traceRows === false) return [];
  const conditions = pageFilterConditions(filter, param);
  if (conditions.length === 0) return [];
  if (table.name === "traces") return conditions;
  return [
    `"trace_id" in (select "trace_id" from ${quote(RQL_SCHEMA)}.${quote("traces")} where ${conditions.join(" and ")})`,
  ];
}

/**
 * The list columns that `each(...)` reads, in their first order: each one is read once per row,
 * so every `each` of one list is the same value.
 */
function eachLists(select: CheckedSelect): string[] {
  const found = new Set<string>();
  const visit = (expr: CheckedExpr | undefined): void => {
    if (!expr) return;
    if (expr.kind === "each") found.add(expr.column);
    for (const child of childrenOf(expr)) visit(child);
  };
  for (const item of select.items) visit(item.expr);
  visit(select.where);
  for (const key of select.groupBy) visit(key);
  visit(select.having);
  for (const order of select.orderBy) visit(order.expr);
  return [...found];
}

/** One row per distinct value of the list: a row whose list is empty or null gives none. */
function eachJoin(column: string): string {
  return `cross join lateral (select distinct "v" from unnest(${quote(column)}) as "u"("v")) as ${eachAlias(column)}`;
}

/** Under a page filter that names the list, only the values it keeps, as the metric form groups. */
function eachFilterConditions(column: string, params: Params, filter: RqlPageFilter): string[] {
  return pageFilterListValues(filter, column).map(
    (values) =>
      `${eachAlias(column)}."v" in (${values.map((value) => params.add(value, "text")).join(", ")})`,
  );
}

function eachAlias(column: string): string {
  return quote(`each_${column}`);
}

function childrenOf(expr: CheckedExpr): CheckedExpr[] {
  switch (expr.kind) {
    case "column":
    case "param":
    case "output":
    case "count_star":
    case "each":
      return [];
    case "aggregate":
    case "rate":
    case "count_if":
      return [expr.arg];
    case "pick":
      return [expr.value, expr.by];
    case "window":
      return [expr.arg, ...expr.partitionBy, ...expr.orderBy.map((order) => order.expr)];
    case "cardinality":
      return [expr.list];
    case "percentile":
      return typeof expr.fraction === "number" ? [expr.arg] : [expr.arg, expr.fraction];
    case "time_bucket":
      return [expr.interval, expr.arg];
    case "contains":
      return [expr.list, expr.value];
    case "attribute":
      return [expr.target, expr.key];
    case "property":
      return [expr.key];
    case "coalesce":
      return expr.args;
    case "binary":
      return [expr.left, expr.right];
    case "unary":
      return [expr.operand];
    case "between":
      return [expr.value, expr.low, expr.high];
    case "in":
      return [expr.value, ...expr.items];
  }
}

/** The totals of the view's trace rows in the window, one row per key. */
function totalsQuery(table: RqlTable, windowSql: string): string {
  const columns = table.columns.map((column) => `${column.total} as ${quote(column.name)}`);
  return `select ${columns.join(", ")} from ${view(table)} where ${windowSql} group by ${quote(table.key ?? "")}`;
}

/** `names`: the output names of a subquery, which an output reference prints in place of `cN`. */
function printExpr(expr: CheckedExpr, params: Params, names?: readonly string[]): string {
  const print = (inner: CheckedExpr) => printExpr(inner, params, names);
  switch (expr.kind) {
    case "column":
      return quote(expr.name);
    case "param":
      return params.add(expr.value, expr.paramType);
    case "output":
      return names ? quote(names[expr.index]) : outputName(expr.index);
    case "count_star":
      return "count(*)";
    case "aggregate":
      return `${expr.fn}(${expr.distinct ? "distinct " : ""}${print(expr.arg)})`;
    case "percentile": {
      const fraction =
        typeof expr.fraction === "number" ? String(expr.fraction) : print(expr.fraction);
      return `percentile_cont(${fraction}) within group (order by ${print(expr.arg)})`;
    }
    case "time_bucket":
      return `date_bin(${print(expr.interval)}, ${print(expr.arg)}, ${BUCKET_ORIGIN})`;
    case "contains":
      return `(${print(expr.list)} @> array[${print(expr.value)}])`;
    case "rate":
      return `avg(case when ${print(expr.arg)} then 1.0 else 0.0 end)::double precision`;
    case "count_if":
      return `count(*) filter (where ${print(expr.arg)})`;
    case "pick": {
      // Postgres has no first or last aggregate: the sorted values, filtered, then the first.
      const value = print(expr.value);
      const by = print(expr.by);
      const order = `${by} ${expr.direction}, ${value} ${expr.direction}`;
      return `(array_agg(${value} order by ${order}) filter (where ${value} is not null and ${by} is not null))[1]`;
    }
    case "cardinality":
      return `coalesce(cardinality(${print(expr.list)}), 0)`;
    case "window": {
      // The offset is a checked whole number from 1 to 100: Postgres reads it as an integer.
      const partition =
        expr.partitionBy.length > 0
          ? `partition by ${expr.partitionBy.map(print).join(", ")} `
          : "";
      const order = expr.orderBy.map((key) => printOrder(key, params, names)).join(", ");
      return `${expr.fn}(${print(expr.arg)}, ${expr.offset}) over (${partition}order by ${order})`;
    }
    case "coalesce":
      return `coalesce(${expr.args.map(print).join(", ")})`;
    case "each":
      return `${eachAlias(expr.column)}."v"`;
    case "attribute":
      return `(${print(expr.target)} ->> ${print(expr.key)})`;
    case "property":
      return `(${quote("properties")} ->> ${print(expr.key)})`;
    case "binary": {
      const left = expr.op === "/" ? `${print(expr.left)}::double precision` : print(expr.left);
      return `(${left} ${BINARY_SQL[expr.op]} ${print(expr.right)})`;
    }
    case "unary": {
      const postfix = POSTFIX_SQL[expr.op];
      if (postfix) return `(${print(expr.operand)} ${postfix})`;
      return `(${expr.op === "NOT" ? "not" : "-"} ${print(expr.operand)})`;
    }
    case "between":
      return `(${print(expr.value)} ${expr.negated ? "not " : ""}between ${print(expr.low)} and ${print(expr.high)})`;
    case "in":
      return `(${print(expr.value)} ${expr.negated ? "not " : ""}in (${expr.items.map(print).join(", ")}))`;
  }
}

function view(table: RqlTable): string {
  return `${quote(RQL_SCHEMA)}.${quote(table.view)}`;
}

function outputName(index: number): string {
  return quote(`c${index + 1}`);
}

/** Quotes a name of the catalog. Only catalog names and `cN` reach this function. */
export function quote(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`not a catalog name: ${name}`);
  return `"${name}"`;
}
