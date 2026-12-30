import type { BinaryOp, UnaryOp } from "../ast";
import type { RqlTable, RqlType } from "../catalog";
import type { CheckedExpr, CheckedOrder, CheckedSelect, ParamType, ParamValue } from "../check";
import type { RqlCheckedQuery } from "../compile";
import { ERROR_CODE_KEYS, ERROR_CODE_PATTERN, WITHHELD_VALUE } from "../error-code";
import { RQL_LIMITS } from "../limits";
import { type PageFilterSyntax, pageFilterConditions, pageFilterListValues } from "../page-filter";
import type { RqlWindow } from "../window";

/**
 * The printer of RQL: ClickHouse SQL from the checked tree. Each name comes from the catalog, each
 * value is a typed query parameter `{pN:Type}`, and each output column is `cN`. No text of the
 * query reaches the SQL. The views of the database `rql` have the names and the types of the
 * catalog.
 *
 * RQL keeps the meaning of standard SQL (Postgres), and where ClickHouse differs, the print says
 * what standard SQL does: an aggregate over no
 * row is null (`-OrNull`), a null sorts as in Postgres (the null order is always printed), a
 * division by zero is an error, a null condition is false, a missing map key is null, and a time
 * bucket starts on a Monday at midnight UTC. The query runs with `CLICKHOUSE_RQL_SETTINGS`.
 */

export interface ClickHouseSql {
  sql: string;
  /** The values of `{p1:...}`, `{p2:...}`...: `p1` and `p2` are the window bounds. */
  params: ParamValue[];
  /** The index in `params` of the outer LIMIT: no other value shares it. */
  limitParam: number;
}

/**
 * The settings each RQL query runs with: the profile of the user of RQL fixes them
 * (`clickhouse/access.ts`). A select item `sum(x) as x` must not hide the column `x` from WHERE,
 * GROUP BY and the other items, as in Postgres: ClickHouse reads a name as an alias first without
 * `prefer_column_name_to_alias`. A lookup with no row gives null, as a Postgres subquery does,
 * with `join_use_nulls` (a list gives an empty list: ClickHouse has no null list).
 */
export const CLICKHOUSE_RQL_SETTINGS = {
  prefer_column_name_to_alias: 1,
  join_use_nulls: 1,
} as const;

/** The query parameters of a ClickHouse print, by name: `p1`, `p2`... */
export function clickHouseParams(params: readonly unknown[]): Record<string, unknown> {
  return Object.fromEntries(params.map((value, i) => [`p${i + 1}`, value]));
}

/** The alias of a subquery in FROM: the outer query reads its columns by name. */
const SUBQUERY_ALIAS = "sub";
/** The origin of `time_bucket` in Unix milliseconds: Monday 2000-01-03 at midnight UTC. */
const BUCKET_ORIGIN_MS = Date.UTC(2000, 0, 3);
const UNIT_MS: Readonly<Record<string, number>> = {
  minute: 60_000,
  hour: 3_600_000,
  day: 86_400_000,
  week: 7 * 86_400_000,
};
/** The interval the check gives `time_bucket`: a count and a unit (`checkInterval`). */
const INTERVAL = /^(\d{1,4}) (minute|hour|day|week)s?$/;

const PARAM_TYPES: Readonly<Record<ParamType, string>> = {
  text: "String",
  bigint: "Int64",
  "double precision": "Float64",
  boolean: "Bool",
  timestamptz: "DateTime64(3, 'UTC')",
  // An interval is printed as a literal of `time_bucket`, never as a parameter.
  interval: "",
};

const BINARY_SQL: Readonly<Record<Exclude<BinaryOp, "/">, string>> = {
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
  LIKE: "like",
  "NOT LIKE": "not like",
  ILIKE: "ilike",
  "NOT ILIKE": "not ilike",
};

/** A map read that gives null for a missing key, as `->>` does. */
function mapRead(map: string, key: string): string {
  return `if(mapContains(${map}, ${key}), ${map}[${key}], NULL)`;
}

const FILTER_SYNTAX: PageFilterSyntax = {
  listHas: (column, value) => `has("${column}", ${value})`,
  property: (name) => mapRead(quote("properties"), name),
};

/**
 * The ClickHouse SQL of a checked query, with `limit` rows at most. `database` holds the views:
 * `rql`, or a test's own database.
 */
export function printClickHouse(
  query: RqlCheckedQuery,
  limit: number,
  { database = RQL_SCHEMA }: { database?: string } = {},
): ClickHouseSql {
  const params = new Params(database, query.errorCodesOnly);
  params.add(query.window.from.toISOString(), "timestamptz");
  params.add(query.window.to.toISOString(), "timestamptz");
  const sql = printSelect(query.select, params, query.window, query.filter, "positions");
  const limitParam = params.addOwn(limit, "bigint");
  return {
    sql: `${sql} limit ${limitParam.placeholder}`,
    params: params.values,
    limitParam: limitParam.index,
  };
}

function printSelect(
  select: CheckedSelect,
  params: Params,
  window: RqlWindow,
  filter: RqlQueryFilter,
  outputs: "positions" | "names",
): string {
  const lists = eachLists(select);
  const table = select.table;
  const scope = [
    ...(table.grain === "derived" ? [] : [windowCondition(table, params, window)]),
    ...(table.grain === "derived" ? [] : pageFilterCondition(table, params, filter)),
    ...lists.flatMap((column) => eachFilterConditions(column, params, filter)),
  ];
  const printer = new Printer(params, select, outputs);
  const print = (expr: CheckedExpr) => printer.expr(expr);

  const items = select.items.map(
    (item, i) => `${print(item.expr)} as ${outputs === "names" ? quote(item.name) : outputName(i)}`,
  );
  const parts = [`select ${select.distinct ? "distinct " : ""}${items.join(", ")}`];
  const where = (conditions: string[]) => {
    const all = [...conditions, ...(select.where ? [condition(print(select.where))] : [])];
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
    parts.push(
      `from ${[source(table, columnsOf(select), params), ...lists.map(eachJoin)].join(" ")}`,
    );
    where(scope);
  } else {
    parts.push(`from (${totalsQuery(table, params, scope.join(" and "))}) as ${quote(table.name)}`);
    where([]);
  }
  if (select.groupBy.length > 0) parts.push(`group by ${select.groupBy.map(print).join(", ")}`);
  if (select.having) parts.push(`having ${condition(print(select.having))}`);
  if (select.orderBy.length > 0) {
    parts.push(`order by ${select.orderBy.map((order) => printer.order(order)).join(", ")}`);
  }
  return parts.join(" ");
}

type RqlQueryFilter = RqlCheckedQuery["filter"];

/** A condition that is null keeps no row: in WHERE and HAVING, as in Postgres. */
function condition(sql: string): string {
  return `ifNull(${sql}, false)`;
}

/** The bound parameters of one query: `{pN:Type}`, an equal value with an equal type shared. */
class Params {
  constructor(
    readonly database: string,
    readonly errorCodesOnly: boolean,
  ) {}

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

  addOwn(value: ParamValue, type: ParamType): { placeholder: string; index: number } {
    if (type === "interval") throw new Error("an interval is no parameter of ClickHouse");
    this.values.push(type === "timestamptz" ? clickHouseTime(String(value)) : value);
    const index = this.values.length - 1;
    return { placeholder: `{p${index + 1}:${PARAM_TYPES[type]}}`, index };
  }
}

/** An ISO 8601 instant as ClickHouse reads a `DateTime64(3, 'UTC')` parameter. */
function clickHouseTime(iso: string): string {
  const time = new Date(iso);
  if (Number.isNaN(time.getTime())) throw new Error(`not a timestamp: ${iso}`);
  return time.toISOString().replace("T", " ").replace("Z", "");
}

function windowCondition(table: RqlTable, params: Params, window: RqlWindow): string {
  const column = quote(
    window.by === "known" ? (table.knownColumn ?? table.timeColumn) : table.timeColumn,
  );
  const from = params.add(window.from.toISOString(), "timestamptz");
  const to = params.add(window.to.toISOString(), "timestamptz");
  return `${column} >= ${from} and ${column} < ${to}`;
}

/** The page filter, as `postgres.ts` applies it: on the traces of the rows. */
function pageFilterCondition(table: RqlTable, params: Params, filter: RqlQueryFilter): string[] {
  const param = (value: string | number) =>
    typeof value === "number" ? params.add(value, "double precision") : params.add(value, "text");
  if (table.traceRows === false) return [];
  const conditions = pageFilterConditions(filter, param, FILTER_SYNTAX);
  if (conditions.length === 0) return [];
  if (table.name === "traces") return conditions;
  return [
    `"trace_id" in (select "trace_id" from ${quote(params.database)}.${quote("traces")} where ${conditions.join(" and ")})`,
  ];
}

/**
 * A column Postgres reads from another table: in ClickHouse it comes from a lookup view of the
 * RQL database (`clickhouse/migrations/`), joined by `on` only when a query names it. `when`
 * keeps the value for some rows only, as the Postgres view does.
 */
interface Lookup {
  view: string;
  on: readonly string[];
  columns: readonly string[];
  when?: string;
}

const TRACE_TASKS: Lookup = { view: "lookup_trace_tasks", on: ["trace_id"], columns: ["tasks"] };

/** The lookups of each table, by the columns they give. */
export const CLICKHOUSE_LOOKUPS: Readonly<Partial<Record<string, readonly Lookup[]>>> = {
  events: [
    { view: "lookup_trace_tools", on: ["trace_id"], columns: ["tools"] },
    TRACE_TASKS,
    {
      view: "lookup_llm_calls",
      on: ["trace_id", "span_id"],
      columns: ["cache_write_tokens", "finish_reason"],
      when: `"base"."type" = 'llm_call'`,
    },
  ],
  traces: [TRACE_TASKS],
  scores: [
    { view: "lookup_scorers", on: ["scorer_id"], columns: ["scorer", "scorer_kind"] },
    {
      view: "lookup_score_traces",
      on: ["trace_id"],
      columns: [
        "session_id",
        "user_id",
        "service_name",
        "environment",
        "models",
        "tools",
        "agents",
        "mcp_servers",
        "trace_has_error",
        "trace_input_tokens",
        "trace_output_tokens",
        "trace_cost_usd",
        "properties",
      ],
    },
    TRACE_TASKS,
  ],
};

/**
 * What a table read reads: its view, or, when the query names a column of a lookup, its view with
 * each such lookup joined, under the table's name.
 */
function source(table: RqlTable, named: ReadonlySet<string>, params: Params): string {
  const lookups = (CLICKHOUSE_LOOKUPS[table.name] ?? []).filter((lookup) =>
    lookup.columns.some((column) => named.has(column)),
  );
  if (lookups.length === 0) return view(table, params);
  const base = quote("base");
  // Each column of the view by name: with a join, `base.*` would name them after the table.
  const looked = new Set(
    (CLICKHOUSE_LOOKUPS[table.name] ?? []).flatMap((lookup) => lookup.columns),
  );
  const columns = table.columns
    .filter((column) => !looked.has(column.name))
    .map((column) => `${base}.${quote(column.name)} as ${quote(column.name)}`);
  const joins: string[] = [];
  lookups.forEach((lookup, i) => {
    const alias = quote(`lookup_${i + 1}`);
    for (const column of lookup.columns.filter((name) => named.has(name))) {
      const value = `${alias}.${quote(column)}`;
      columns.push(
        `${lookup.when ? `if(${lookup.when}, ${value}, NULL)` : value} as ${quote(column)}`,
      );
    }
    const on = lookup.on.map((key) => `${alias}.${quote(key)} = ${base}.${quote(key)}`);
    joins.push(
      `left join ${quote(params.database)}.${quote(lookup.view)} as ${alias} on ${on.join(" and ")}`,
    );
  });
  return `(select ${columns.join(", ")} from ${view(table, params)} as ${base} ${joins.join(" ")}) as ${quote(table.name)}`;
}

/** The columns of the table a select names, in any clause; a list `each` reads counts too. */
function columnsOf(select: CheckedSelect): Set<string> {
  const found = new Set<string>();
  const visit = (expr: CheckedExpr | undefined): void => {
    if (!expr) return;
    if (expr.kind === "column") found.add(expr.name);
    if (expr.kind === "each") found.add(expr.column);
    if (expr.kind === "property") found.add("properties");
    for (const child of childrenOf(expr)) visit(child);
  };
  for (const item of select.items) visit(item.expr);
  visit(select.where);
  for (const key of select.groupBy) visit(key);
  visit(select.having);
  for (const order of select.orderBy) visit(order.expr);
  return found;
}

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

/**
 * One row per distinct value of the list; a row whose list is empty gives none. One ARRAY JOIN per
 * list: lists in one ARRAY JOIN would pair up, and Postgres gives each pair of values.
 */
function eachJoin(column: string): string {
  return `array join arrayDistinct(${quote(column)}) as ${eachAlias(column)}`;
}

function eachFilterConditions(column: string, params: Params, filter: RqlQueryFilter): string[] {
  return pageFilterListValues(filter, column).map(
    (values) =>
      `${eachAlias(column)} in (${values.map((value) => params.add(value, "text")).join(", ")})`,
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

/**
 * The total of a column of `sessions` and `users` in ClickHouse: the catalog's `total` is Postgres,
 * and the one total that is not also ClickHouse is written here.
 */
const CLICKHOUSE_TOTALS: Readonly<Record<string, string>> = {
  error_count: 'countIf(ifNull("has_error", false))',
};

/** The totals of the view's trace rows in the window, one row per key. */
function totalsQuery(table: RqlTable, params: Params, windowSql: string): string {
  const columns = table.columns.map(
    (column) => `${CLICKHOUSE_TOTALS[column.name] ?? column.total} as ${quote(column.name)}`,
  );
  return `select ${columns.join(", ")} from ${view(table, params)} where ${windowSql} group by ${quote(table.key ?? "")}`;
}

class Printer {
  constructor(
    private readonly params: Params,
    private readonly select: CheckedSelect,
    private readonly outputs: "positions" | "names",
  ) {}

  order(order: CheckedOrder): string {
    const direction = order.direction ?? "asc";
    // Postgres sorts a null as the largest value: last going up, first going down.
    const nulls = order.nulls ?? (direction === "desc" ? "first" : "last");
    return `${this.expr(order.expr)} ${direction} nulls ${nulls}`;
  }

  /** The read of one attribute. Every clause reads an error type through the same expression. */
  private attribute(key: CheckedExpr, read: string): string {
    const name = key.kind === "param" ? String(key.value) : "";
    if (!this.params.errorCodesOnly || !ERROR_CODE_KEYS.includes(name)) return read;
    return `multiIf(isNull(${read}), NULL, match(assumeNotNull(${read}), '${ERROR_CODE_PATTERN}'), ${read}, '${WITHHELD_VALUE}')`;
  }

  expr(expr: CheckedExpr): string {
    const print = (inner: CheckedExpr) => this.expr(inner);
    switch (expr.kind) {
      case "column":
        return quote(expr.name);
      case "param":
        return this.params.add(expr.value, expr.paramType);
      case "output":
        // In a subquery an output name can be a column's name too, and ClickHouse would read the
        // column: the expression itself is the output.
        return this.outputs === "names"
          ? print(this.select.items[expr.index].expr)
          : outputName(expr.index);
      case "count_star":
        return "count()";
      case "aggregate":
        if (expr.fn === "count")
          return `count(${expr.distinct ? "distinct " : ""}${print(expr.arg)})`;
        return `${expr.fn}OrNull(${print(expr.arg)})`;
      case "percentile":
        return `quantileExactInclusiveOrNull(${this.fraction(expr.fraction)})(${print(expr.arg)})`;
      case "time_bucket":
        return timeBucket(expr.interval, print(expr.arg));
      case "contains": {
        const value = print(expr.value);
        // `@>` never finds a null value.
        return `if(isNull(${value}), false, has(${print(expr.list)}, ${value}))`;
      }
      case "rate":
        return `avgOrNull(if(ifNull(${print(expr.arg)}, false), 1.0, 0.0))`;
      case "count_if":
        return `countIf(ifNull(${print(expr.arg)}, false))`;
      case "pick": {
        // The value of the smallest (or largest) `by`, the value breaking a tie, nulls skipped.
        const value = print(expr.value);
        const by = print(expr.by);
        const fn = expr.direction === "asc" ? "argMinIfOrNull" : "argMaxIfOrNull";
        return `${fn}(assumeNotNull(${value}), (assumeNotNull(${by}), assumeNotNull(${value})), isNotNull(${value}) and isNotNull(${by}))`;
      }
      case "cardinality":
        return `length(${print(expr.list)})`;
      case "window": {
        const partition =
          expr.partitionBy.length > 0
            ? `partition by ${expr.partitionBy.map(print).join(", ")} `
            : "";
        const order = expr.orderBy.map((key) => this.order(key)).join(", ");
        // A row with no row `offset` away gives null, as in Postgres: the default of a Nullable.
        return `${expr.fn}InFrame(toNullable(${print(expr.arg)}), ${expr.offset}) over (${partition}order by ${order} rows between unbounded preceding and unbounded following)`;
      }
      case "coalesce": {
        // ClickHouse has no common type of Int64 and Float64: a number reads each integer as one.
        const arg = (inner: CheckedExpr) =>
          expr.type === "number" && inner.type === "integer"
            ? `toFloat64(${print(inner)})`
            : print(inner);
        return `coalesce(${expr.args.map(arg).join(", ")})`;
      }
      case "each":
        return eachAlias(expr.column);
      case "attribute":
        return this.attribute(expr.key, mapRead(print(expr.target), print(expr.key)));
      case "property":
        return mapRead(quote("properties"), print(expr.key));
      case "binary": {
        if (expr.op === "/") {
          // Postgres refuses a division by zero; ClickHouse would give inf or nan.
          const right = print(expr.right);
          return `(toFloat64(${print(expr.left)}) / (${right} + throwIf(ifNull(${right} = 0, false), 'division by zero')))`;
        }
        return `(${print(expr.left)} ${BINARY_SQL[expr.op]} ${print(expr.right)})`;
      }
      case "unary":
        return unary(expr.op, print(expr.operand));
      case "between":
        return `(${print(expr.value)} ${expr.negated ? "not " : ""}between ${print(expr.low)} and ${print(expr.high)})`;
      case "in": {
        // ClickHouse takes only constants in a list of IN: each item is an equality, as in Postgres.
        const value = print(expr.value);
        const any = `(${expr.items.map((item) => `${value} = ${print(item)}`).join(" or ")})`;
        return expr.negated ? `(not ${any})` : any;
      }
    }
  }

  /** A quantile's level is a constant of ClickHouse: the checked fraction, printed as a number. */
  private fraction(fraction: number | CheckedExpr): string {
    const value =
      typeof fraction === "number"
        ? fraction
        : fraction.kind === "param" && typeof fraction.value === "number"
          ? fraction.value
          : Number.NaN;
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      throw new Error("a percentile's fraction is not a number from 0 to 1");
    }
    return String(value);
  }
}

function unary(op: UnaryOp, operand: string): string {
  switch (op) {
    case "IS NULL":
      return `(${operand} is null)`;
    case "IS NOT NULL":
      return `(${operand} is not null)`;
    case "IS TRUE":
      return `ifNull(${operand}, false)`;
    case "IS NOT TRUE":
      return `(not ifNull(${operand}, false))`;
    case "IS FALSE":
      return `(not ifNull(${operand}, true))`;
    case "IS NOT FALSE":
      return `ifNull(${operand}, true)`;
    case "NOT":
      return `(not ${operand})`;
    default:
      return `(- ${operand})`;
  }
}

/**
 * `date_bin` of Postgres: the start of the bucket of `interval` that holds the time, buckets
 * counted from a Monday at midnight UTC, to the millisecond. The interval is a checked count and
 * unit, printed as a number of milliseconds.
 */
function timeBucket(interval: CheckedExpr, time: string): string {
  const match =
    interval.kind === "param" && typeof interval.value === "string"
      ? INTERVAL.exec(interval.value)
      : null;
  if (!match) throw new Error("time_bucket's interval is not a checked interval");
  const size = Number(match[1]) * UNIT_MS[match[2]];
  const ms = `toUnixTimestamp64Milli(toDateTime64(${time}, 3, 'UTC'))`;
  return `fromUnixTimestamp64Milli(toInt64(${BUCKET_ORIGIN_MS} + floor((${ms} - ${BUCKET_ORIGIN_MS}) / ${size}) * ${size}), 'UTC')`;
}

function view(table: RqlTable, params: Params): string {
  return `${quote(params.database)}.${quote(table.view)}`;
}

function outputName(index: number): string {
  return quote(`c${index + 1}`);
}

/** The types whose cells have no bound of their own: a text, a list, a JSON object. */
const LONG_TYPES: ReadonlySet<RqlType> = new Set(["text_list", "attributes", "properties"]);
const SQL_CELL_CHARS = RQL_LIMITS.maxCellChars + 1;

/**
 * The SQL with each long cell cut in ClickHouse, so a long value never reaches the runner whole. A text
 * keeps its first characters. A list or a map becomes its JSON, marked `j`, or, over the cap, the
 * first characters of its JSON, marked `s`: `decodeClickHouseRow` reads the mark. A timestamp is
 * read in UTC to the millisecond.
 */
export function cutCellsClickHouseSql(sql: string, columns: readonly { type: RqlType }[]): string {
  const cells = columns.map(({ type }, i) => {
    const name = outputName(i);
    if (type === "text") return `substringUTF8(${name}, 1, ${SQL_CELL_CHARS}) as ${name}`;
    if (type === "timestamp") return `toDateTime64(${name}, 3, 'UTC') as ${name}`;
    if (!LONG_TYPES.has(type)) return name;
    const json = `toJSONString(${name})`;
    return `if(lengthUTF8(${json}) > ${RQL_LIMITS.maxCellChars}, concat('s', substringUTF8(${json}, 1, ${SQL_CELL_CHARS})), concat('j', ${json})) as ${name}`;
  });
  return `select ${cells.join(", ")} from (${sql}) as "rql_rows"`;
}

/**
 * A row of `cutCellsClickHouseSql`, as JSONCompactEachRow gives it, in the values of a result: a
 * timestamp as an ISO 8601 string, a list or a map as its value (or the cut text of its JSON). A
 * 64-bit integer stays a string, as ClickHouse gives it; `shapeRows` reads it.
 */
export function decodeClickHouseRow(
  row: readonly unknown[],
  columns: readonly { type: RqlType }[],
): unknown[] {
  return row.map((value, i) => {
    if (value === null || value === undefined) return null;
    const type = columns[i]?.type;
    if (type === "timestamp" && typeof value === "string") {
      return new Date(`${value.replace(" ", "T")}Z`).toISOString();
    }
    if (type !== undefined && LONG_TYPES.has(type) && typeof value === "string") {
      return value.startsWith("j") ? JSON.parse(value.slice(1)) : value.slice(1);
    }
    return value;
  });
}

/** ClickHouse error codes the runner names (`ErrorCodes.cpp`). */
const TIMEOUT_CODES: ReadonlySet<string> = new Set(["159", "394"]); // TIMEOUT_EXCEEDED, QUERY_WAS_CANCELLED
const PERMISSION_CODES: ReadonlySet<string> = new Set(["497"]); // ACCESS_DENIED
const READ_ONLY_CODES: ReadonlySet<string> = new Set(["164"]); // READONLY

/**
 * The RQL kind of a ClickHouse error, for `RqlQueryError`: by its `code` (the number as text), or
 * by the `Code: NNN` of its message, which an error sent in the middle of the rows has.
 */
export function clickHouseErrorKind(
  error: unknown,
): "timeout" | "permission" | "read_only" | "failed" {
  const own = String((error as { code?: unknown } | null)?.code ?? "");
  const message = error instanceof Error ? error.message : String(error);
  const code = /^\d+$/.test(own) ? own : (/\bCode: (\d+)\b/.exec(message)?.[1] ?? "");
  if (TIMEOUT_CODES.has(code)) return "timeout";
  if (PERMISSION_CODES.has(code)) return "permission";
  if (READ_ONLY_CODES.has(code)) return "read_only";
  return "failed";
}

/** The database of the RQL views. */
export const RQL_SCHEMA = "rql";

/** Quotes a name of the catalog. Only catalog names and `cN` reach this function. */
export function quote(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`not a catalog name: ${name}`);
  return `"${name}"`;
}
