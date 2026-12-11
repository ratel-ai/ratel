// The worker loads the package by its name at run time: this import keeps it in the server output.
// The server's process parses with it when no worker is ready.
import {
  type Expr,
  type From,
  type NodeLocation,
  type OrderByStatement,
  parse as parseSql,
  type SelectFromStatement,
  type Statement,
} from "pgsql-ast-parser";
import {
  BINARY_OPS,
  type BinaryOp,
  type ForeignConstruct,
  type ForeignNode,
  type ParsedExpr,
  type ParsedFrom,
  type ParsedOrder,
  type ParsedSelect,
  type ParsedStatement,
  type ParseResult,
  type Span,
  UNARY_OPS,
  type UnaryOp,
} from "../domain/ast";
import { RQL_LIMITS } from "../domain/limits";
import { ParseBudget } from "../domain/parse-budget";
import type { RqlParser } from "../ports/parser";
import { ParsePool } from "./parse-pool";
import { type ParserEvent, ParseWorker, type WorkerParse } from "./parse-worker";

/**
 * The `RqlParser` over `pgsql-ast-parser`. The library parses Postgres; this file maps its tree
 * to the parsed tree of RQL and keeps every refused construct as a `foreign` node.
 *
 * The library parses in a pool of worker threads (`parse-pool.ts`, `parse-worker.ts`): the
 * server's thread waits for no parse, a parse that passes `RQL_LIMITS.parseTimeoutMs` is stopped,
 * and each project has its parse time per minute (`parseBudgetMsPerMinute`). When no worker is
 * ready, the text is parsed in the server's process: a query never fails because the workers start.
 * The text passed the compiler's guard first (`domain/guard.ts`), so that parse is bounded.
 */

const JSON_OPERATORS = new Set(["->", "->>", "#>", "#>>", "?", "?|", "?&", "#-", "@>", "<@"]);

/**
 * How long a text that was not read in `parseTimeoutMs` is refused again with no parse, so that a
 * stored text costs one deadline, not one on each read.
 */
const REMEMBER_TIMED_OUT_MS = 60_000;

/**
 * The texts each parse worker reads before it is ready (`ParseWorkerOptions.warmup`). Together they
 * run the grammar paths of a usual RQL query: calls with `count_if`, GROUP BY, HAVING, ORDER BY,
 * IN, BETWEEN, LIKE, CASE, casts, arithmetic, a subquery in FROM and OVER. A path that no
 * warm-up text runs is cold on its first parse in each worker.
 */
export const RQL_WARMUP_TEXTS: readonly string[] = Object.freeze([
  "select trace_id, count(*) as events, count_if(type = 'tool_call') as tool_calls, " +
    "count_if(status = 'error') as errors from events where name like 'a%' " +
    "group by trace_id having count_if(status = 'error') > 0 and count(*) >= 2 " +
    "order by errors desc nulls last limit 50 offset 10",
  "select service_name, sum(cost_usd) / nullif(count(distinct trace_id), 0) as avg, " +
    "case when has_error then 'e' else 'ok' end as kind, duration_ms::float " +
    "from rql.traces t join rql.events e on e.trace_id = t.trace_id " +
    "where model in ('a', 'b') and not (x between 1 and 2 or y is null) and z <> -1 " +
    "group by 1, 2 order by 2 asc",
  "select avg(errors), count(*) from (select trace_id, count_if(status = 'error') as errors, " +
    "lag(model, 2) over (partition by trace_id order by started_at desc) as previous " +
    "from events) as per_run",
]);

/** The window functions RQL reads: the parser keeps OVER on these, and refuses it on others. */
const WINDOW_FUNCTIONS = new Set(["lead", "lag"]);

/** How many times each worker reads `RQL_WARMUP_TEXTS`: the JIT optimizes a path after a few runs. */
const WARMUP_ROUNDS = 3;

/** The key of the parses of a check with no project: they share one budget. */
export const NO_PROJECT = "";

const PARSE_OPTIONS = { locationTracking: true };

/**
 * The pool and the event reporter of the process, on `globalThis`: Next loads this file once for
 * the boot (`instrumentation-node.ts`) and once for the routes, and both must share one pool.
 */
const SHARED = Symbol.for("ratel.platform.rql-parse-pool");

interface Shared {
  pool?: ParsePool<Statement[]>;
  report?: (event: ParserEvent) => void;
}

function shared(): Shared {
  const holder = globalThis as typeof globalThis & { [SHARED]?: Shared };
  holder[SHARED] ??= {};
  return holder[SHARED];
}

function pool(): ParsePool<Statement[]> {
  const state = shared();
  state.pool ??= new ParsePool<Statement[]>({
    workers: RQL_LIMITS.parseWorkers,
    makeWorker: makeRqlParseWorker,
    queueMax: RQL_LIMITS.parseQueueMax,
    queuePerProject: RQL_LIMITS.parseQueuePerProject,
    queueWaitMs: RQL_LIMITS.parseQueueWaitMs,
    budget: new ParseBudget({
      budgetMs: RQL_LIMITS.parseBudgetMsPerMinute,
      windowMs: 60_000,
      now: () => performance.now(),
    }),
    rememberMs: REMEMBER_TIMED_OUT_MS,
    fallback: parseSqlInProcess,
    onEvent: reportParserEvent,
  });
  return state.pool;
}

/**
 * Sends each event of the parser (a start, a late or failed start, a parse in the server's
 * process) to `report`. The server sets it at boot to log them. Without it, a failed start and a
 * parse in process are process warnings.
 */
export function reportParserEvents(report: (event: ParserEvent) => void): void {
  shared().report = report;
}

/** A worker of the pool: `pgsql-ast-parser`, warm before its first parse. */
export function makeRqlParseWorker(): ParseWorker<Statement[]> {
  return new ParseWorker<Statement[]>({
    module: "pgsql-ast-parser",
    entry: "parse",
    options: PARSE_OPTIONS,
    warmup: Array.from({ length: WARMUP_ROUNDS }, () => RQL_WARMUP_TEXTS).flat(),
    onEvent: reportParserEvent,
  });
}

/** The parse of the worker, in the server's process. */
export function parseSqlInProcess(text: string): WorkerParse<Statement[]> {
  try {
    return { ok: true, value: parseSql(text, PARSE_OPTIONS) };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

/** The parser of the compiler: each parse has `RQL_LIMITS.parseTimeoutMs`. */
export const pgsqlAstParser: RqlParser = {
  parse: (text, project) => parseWithin(text, RQL_LIMITS.parseTimeoutMs, project),
};

/**
 * The same parser on the caller's thread: no worker, no deadline and no parse budget, so its answer
 * never depends on how busy the machine is. For the tests of what a query gives. The server parses
 * with `pgsqlAstParser`.
 */
export const inProcessAstParser: RqlParser = {
  async parse(text) {
    const parsed = parseSqlInProcess(text);
    if (parsed.ok) return { ok: true, statements: parsed.value.map(mapStatement) };
    return { ok: false, message: "message" in parsed ? firstLine(parsed.message) : "" };
  },
};

/**
 * Starts the parser's workers, one after the other, so that the next deadline counts the parse
 * alone. Waits at most `waitMs` for each. False when a worker is not ready.
 */
export function warmParser(waitMs?: number): Promise<boolean> {
  return pool().warm(waitMs);
}

/**
 * Parses `text` in a worker of the pool, in at most `deadlineMs`, for `project`. A parse that
 * passes it is `{ ok: false, timedOut: true }`; a project over its budget is `busy`, with no parse.
 */
export async function parseWithin(
  text: string,
  deadlineMs: number,
  project: string,
  /** False: a text that no worker can parse now is `unavailable`, not parsed in this process. */
  inProcess = true,
): Promise<ParseResult> {
  // A shorter deadline (the rest of a budget) says nothing of the text: it is not remembered.
  const parsed = await pool().parse(
    project,
    text,
    deadlineMs,
    deadlineMs >= RQL_LIMITS.parseTimeoutMs,
    inProcess,
  );
  if (parsed.ok) return { ok: true, statements: parsed.value.map(mapStatement) };
  if ("busy" in parsed) {
    return {
      ok: false,
      busy: true,
      retryAfterMs: parsed.retryAfterMs,
      message:
        parsed.reason === "budget"
          ? "this project used its parse time for this minute"
          : "the parser has too many queries to read",
    };
  }
  if ("timedOut" in parsed) {
    return { ok: false, timedOut: true, message: `it takes more than ${deadlineMs} ms to read` };
  }
  if ("unavailable" in parsed) return { ok: false, unavailable: true, message: parsed.message };
  return { ok: false, message: firstLine(parsed.message) };
}

function mapStatement(statement: Statement): ParsedStatement {
  const at = span(statement._location);
  switch (statement.type) {
    case "select":
      return mapSelect(statement, at);
    case "union":
    case "union all":
      return { kind: "set_operation", op: statement.type, at };
    case "with":
    case "with recursive":
      return { kind: "with", at };
    case "values":
      return { kind: "values", at };
    default:
      return { kind: "other", statementType: statement.type, at };
  }
}

function mapSelect(select: SelectFromStatement, at: Span | undefined): ParsedSelect {
  const foreign: ForeignNode[] = [];
  if (Array.isArray(select.distinct)) {
    foreign.push(foreignNode("distinct_on", "DISTINCT ON", select._location));
  }
  if (select.for) foreign.push(foreignNode("locking", `FOR ${select.for.type}`, select._location));
  if (select.skip) foreign.push(foreignNode("locking", select.skip.type, select._location));
  for (const from of select.from ?? []) {
    if (from.type === "table" && from.name.columnNames?.length) {
      foreign.push(foreignNode("column_aliases", "column aliases", from._location));
    }
  }
  return {
    kind: "select",
    distinct: select.distinct === "distinct",
    columns: (select.columns ?? []).map((column) => ({
      expr: mapExpr(column.expr),
      ...(column.alias ? { alias: column.alias.name } : {}),
      at: span(column._location),
    })),
    from: (select.from ?? []).map(mapFrom),
    ...(select.where ? { where: mapExpr(select.where) } : {}),
    groupBy: (select.groupBy ?? []).map(mapExpr),
    ...(select.having ? { having: mapExpr(select.having) } : {}),
    orderBy: (select.orderBy ?? []).map(mapOrder),
    ...(select.limit?.limit ? { limit: mapExpr(select.limit.limit) } : {}),
    ...(select.limit?.offset ? { offset: mapExpr(select.limit.offset) } : {}),
    foreign,
    at,
  };
}

function mapFrom(from: From): ParsedFrom {
  const at = span(from._location);
  const joined = from.join != null;
  switch (from.type) {
    case "table":
      return {
        kind: "table",
        name: from.name.name,
        ...(from.name.schema ? { schema: from.name.schema } : {}),
        ...(from.name.alias ? { alias: from.name.alias } : {}),
        joined,
        at,
      };
    case "statement":
      return {
        kind: "subquery",
        statement: mapStatement(from.statement),
        ...(from.alias ? { alias: from.alias } : {}),
        joined,
        at,
      };
    case "call":
      return { kind: "function", name: from.function.name, joined, at };
  }
}

function mapExpr(expr: Expr): ParsedExpr {
  const at = span(expr._location);
  switch (expr.type) {
    case "ref":
      if (expr.name === "*") return { kind: "star", ...qualifier(expr.table), at };
      return { kind: "column", name: expr.name, ...qualifier(expr.table), at };
    case "string":
      return { kind: "string", value: expr.value, at };
    case "integer":
      return { kind: "integer", value: expr.value, at };
    case "numeric":
      return { kind: "number", value: expr.value, at };
    case "boolean":
      return { kind: "boolean", value: expr.value, at };
    case "null":
      return { kind: "null", at };
    case "arrayIndex":
      return { kind: "index", target: mapExpr(expr.array), key: mapExpr(expr.index), at };
    case "ternary":
      return {
        kind: "between",
        negated: expr.op === "NOT BETWEEN",
        value: mapExpr(expr.value),
        low: mapExpr(expr.lo),
        high: mapExpr(expr.hi),
        at,
      };
    case "binary":
      return mapBinary(expr, at);
    case "unary":
      if (expr.opSchema || !isUnaryOp(expr.op)) return foreign("operator", expr.op, at);
      return { kind: "unary", op: expr.op, operand: mapExpr(expr.operand), at };
    case "call":
      return mapCall(expr, at);
    case "cast":
      return foreign("cast", "::", at);
    case "constant":
      return foreign("cast", "typed literal", at);
    case "member":
      return foreign("json_operator", expr.op, at);
    case "parameter":
      return foreign("parameter", expr.name, at);
    case "keyword":
      return foreign("keyword", expr.keyword, at);
    case "extract":
      return foreign("extract", "extract", at);
    case "case":
      return foreign("case", "CASE", at);
    case "list":
      return foreign("row", "row", at);
    case "array":
      return foreign("array", "ARRAY", at);
    case "select":
    case "union":
    case "union all":
    case "with":
    case "with recursive":
    case "values":
    case "array select":
      return foreign("subquery", "subquery", at);
    default:
      return foreign("expression", expr.type, at);
  }
}

function mapBinary(expr: Extract<Expr, { type: "binary" }>, at: Span | undefined): ParsedExpr {
  if (expr.op === "IN" || expr.op === "NOT IN") {
    // `in ('a')` parses as one value, not as a list of one.
    const items = expr.right.type === "list" ? expr.right.expressions : [expr.right];
    return {
      kind: "in",
      negated: expr.op === "NOT IN",
      value: mapExpr(expr.left),
      items: items.map(mapExpr),
      at,
    };
  }
  if (expr.opSchema || !isBinaryOp(expr.op)) {
    const construct = JSON_OPERATORS.has(expr.op) ? "json_operator" : "operator";
    return foreign(construct, expr.op, at);
  }
  return { kind: "binary", op: expr.op, left: mapExpr(expr.left), right: mapExpr(expr.right), at };
}

function mapCall(expr: Extract<Expr, { type: "call" }>, at: Span | undefined): ParsedExpr {
  const name = expr.function.name;
  if (expr.function.schema)
    return foreign("schema_function", `${expr.function.schema}.${name}`, at);
  if (expr.over && !WINDOW_FUNCTIONS.has(name.toLowerCase())) {
    return foreign("window_function", name, at);
  }
  if (expr.filter) return foreign("aggregate_filter", name, at);
  if (expr.withinGroup) return foreign("within_group", name, at);
  if (expr.orderBy?.length) return foreign("aggregate_order", name, at);
  return {
    kind: "call",
    name,
    args: expr.args.map(mapExpr),
    distinct: expr.distinct === "distinct",
    ...(expr.over
      ? {
          over: {
            partitionBy: (expr.over.partitionBy ?? []).map(mapExpr),
            orderBy: (expr.over.orderBy ?? []).map(mapOrder),
          },
        }
      : {}),
    at,
  };
}

function mapOrder(order: OrderByStatement): ParsedOrder {
  return {
    expr: mapExpr(order.by),
    ...(order.order ? { direction: order.order === "DESC" ? "desc" : "asc" } : {}),
    ...(order.nulls ? { nulls: order.nulls === "FIRST" ? "first" : "last" } : {}),
    at: span(order._location),
  };
}

function qualifier(table: { name: string; schema?: string } | undefined): { table?: string } {
  if (!table) return {};
  return { table: table.schema ? `${table.schema}.${table.name}` : table.name };
}

function foreign(construct: ForeignConstruct, detail: string, at: Span | undefined): ForeignNode {
  return { kind: "foreign", construct, detail, ...(at ? { at } : {}) };
}

function foreignNode(
  construct: ForeignConstruct,
  detail: string,
  location: NodeLocation | undefined,
): ForeignNode {
  return foreign(construct, detail, span(location));
}

function isBinaryOp(op: string): op is BinaryOp {
  return (BINARY_OPS as readonly string[]).includes(op);
}

function isUnaryOp(op: string): op is UnaryOp {
  return (UNARY_OPS as readonly string[]).includes(op);
}

function span(location: NodeLocation | undefined): Span | undefined {
  return location ? { start: location.start, end: location.end } : undefined;
}

function firstLine(message: string): string {
  return message.split("\n")[0].trim();
}

function reportParserEvent(event: ParserEvent): void {
  const report = shared().report;
  try {
    if (report) report(event);
    else if (event.kind === "start_failed" || event.kind === "fallback")
      process.emitWarning(`RQL parser: ${JSON.stringify(event)}`);
  } catch {
    // A report never fails a parse.
  }
}
