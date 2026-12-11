import assert from "node:assert/strict";
import { test } from "node:test";
import { ParseWorker } from "../adapters/parse-worker";
import { compileRql, type RqlErrorCode } from "../compile";
import { RQL_TABLES, type RqlTable } from "../domain/catalog";
import { passesGuard } from "../domain/guard";
import { RQL_LIMITS } from "../domain/limits";
import { fromThread, stopClock } from "./test-support";

/**
 * A seeded run of generated queries through the compiler. A case depends only on the seed and its
 * index, so a run repeats. Half of the cases are queries written from the catalog; the other half
 * are the same queries with tokens deleted, repeated, swapped and inserted, and with long runs of
 * one token up to the length cap. Each case must hold the properties of `compileRql`:
 *
 * 1. it never throws;
 * 2. a refusal has a known code, a message and a fix;
 * 3. it parses a text that passes the guard once, in a worker, with the deadline `RQL_LIMITS.parseTimeoutMs`:
 *    the worker stops a longer parse (`parse-bound.test.ts`);
 * 4. the SQL of a compiled query reads only the `rql` views and calls only the functions the
 *    compiler prints.
 *
 * The clock of this thread stands still, so no deadline passes and a case gives the same result on
 * a slow machine.
 */

const SEED = 20261129;
const CASES = 3_000;
const NOW = new Date("2026-11-25T12:00:00.000Z");

/** Every error code of the compiler: a new code must be added here. */
const CODES: Record<RqlErrorCode, true> = {
  empty_query: true,
  rql_busy: true,
  syntax_error: true,
  multiple_statements: true,
  not_a_select: true,
  set_operation: true,
  cte: true,
  join: true,
  subquery: true,
  missing_from: true,
  multiple_tables: true,
  table_function: true,
  unknown_table: true,
  unknown_column: true,
  unknown_function: true,
  postgres_syntax: true,
  unsupported_clause: true,
  wrong_arguments: true,
  type_mismatch: true,
  aggregate_misuse: true,
  ungrouped_column: true,
  invalid_literal: true,
  invalid_limit: true,
  invalid_window: true,
  query_too_long: true,
  too_many_columns: true,
  too_many_items: true,
  property_not_indexed: true,
  property_is_column: true,
  attribute_is_property: true,
  parser_unavailable: true,
};

/** The functions the compiler prints. */
const SQL_FUNCTIONS = [
  "count",
  "sum",
  "avg",
  "min",
  "max",
  "percentile_cont",
  "date_bin",
  "coalesce",
  "unnest",
];
/** The other words the compiler prints. */
const SQL_WORDS = new Set(
  (
    "select distinct as from where and or not group by having order asc desc nulls first last limit " +
    "is null true false between in like ilike within filter case when then else end cross join " +
    "lateral any array"
  )
    .split(" ")
    .concat(SQL_FUNCTIONS),
);
const VIEWS = new Set(RQL_TABLES.map(({ view }) => view));
const ORIGIN = "timestamptz '2000-01-03 00:00:00+00'";
const SQL_TOKEN =
  /"[^"]*"|\$\d+::(?:double precision|text|bigint|boolean|timestamptz|interval)\b|::double precision\b|[a-z_]+|\d+\.\d+|->>|@>|<>|<=|>=|[(),.*=<>+\-/[\]]|\S/g;

stopClock();

test(`${CASES} generated queries hold the properties of the compiler`, async (t) => {
  const parse = t.mock.method(ParseWorker.prototype, "parse");
  const seen = { ok: 0, refused: 0, written: 0, writtenOk: 0 };
  for (let index = 0; index < CASES; index += 1) {
    const { text, written, options } = makeCase(SEED, index);
    const label = `case ${index} of seed ${SEED}: ${JSON.stringify(text.slice(0, 300))}`;
    parse.mock.resetCalls();
    // Each case its own project: the cases do not share one parse budget.
    const compile = () => fromThread(compileRql(text, { ...options, project: `case-${index}` }));
    const result = await attempt(compile, label);
    const parses = parse.mock.calls.map((call) => call.arguments);
    // A text that the guard refuses has no parse.
    const parsed = text.trim() !== "" && passesGuard(text);
    assert.deepEqual(parses, parsed ? [[text, RQL_LIMITS.parseTimeoutMs]] : [], label);
    if (result.ok) {
      seen.ok += 1;
      assert.deepEqual(sqlFaults(result.sql, result.params.length), [], `${label}\n${result.sql}`);
      assert.ok(result.limit >= 0 && result.limit <= RQL_LIMITS.maxLimit, label);
      assert.ok(result.columns.length <= RQL_LIMITS.maxSelectItems, label);
    } else {
      seen.refused += 1;
      const { code, message, fix } = result.error;
      assert.ok(Object.hasOwn(CODES, code), `unknown code ${code}, ${label}`);
      assert.notEqual(code, "parser_unavailable", `the parser did not run, ${label}`);
      assert.ok(typeof message === "string" && message.length > 0, `no message, ${label}`);
      assert.ok(typeof fix === "string" && fix.length > 0, `no fix, ${label}`);
    }
    if (written) {
      seen.written += 1;
      if (result.ok) seen.writtenOk += 1;
    }
  }
  // The run reads both sides: most written queries compile, and many changed ones are refused.
  assert.ok(seen.writtenOk > seen.written * 0.95, JSON.stringify(seen));
  assert.ok(seen.refused > CASES / 5, JSON.stringify(seen));
});

async function attempt<T>(run: () => Promise<T>, label: string): Promise<T> {
  try {
    return await run();
  } catch (error) {
    return assert.fail(`the compiler threw ${String(error)}, ${label}`);
  }
}

/** What in a printed SQL text the compiler does not print; empty when all of it is known. */
function sqlFaults(sql: string, paramCount: number): string[] {
  const faults: string[] = [];
  const tokens = sql.split(ORIGIN).join(" ").match(SQL_TOKEN) ?? [];
  let relations = 0;
  for (const [i, token] of tokens.entries()) {
    const [before, next, afterNext] = [tokens[i - 1], tokens[i + 1], tokens[i + 2]];
    if (token.startsWith('"')) {
      const name = token.slice(1, -1);
      if (!/^[a-z_][a-z0-9_]*$/.test(name)) faults.push(`name ${token}`);
      if (next === "." && name === "rql") {
        if (before !== "from" || !VIEWS.has((afterNext ?? "").slice(1, -1)))
          faults.push(`relation ${token}.${afterNext}`);
        relations += 1;
      } else if (next === "." && !(name.startsWith("each_") && afterNext === '"v"')) {
        faults.push(`qualified name ${token}.${afterNext}`);
      }
      if (next === "(" && name !== "u") faults.push(`call of ${token}`);
    } else if (token.startsWith("$")) {
      const n = Number(/^\$(\d+)/.exec(token)?.[1]);
      if (!(n >= 1 && n <= paramCount)) faults.push(`parameter ${token}`);
    } else if (/^[a-z_]+$/.test(token)) {
      if (!SQL_WORDS.has(token)) faults.push(`word ${token}`);
      if (token === "from" && !(next === '"rql"' || next === "(" || next === "unnest"))
        faults.push(`from ${next}`);
      if (token === "join" && next !== "lateral") faults.push(`join ${next}`);
    } else if (/^\d/.test(token)) {
      if (!/^(?:[01]\.0|0\.(?:5|9|95|99))$/.test(token)) faults.push(`number ${token}`);
    } else if (!/^(?:::double precision|->>|@>|<>|<=|>=|[(),.*=<>+\-/[\]])$/.test(token)) {
      faults.push(`character ${JSON.stringify(token)}`);
    }
  }
  if (relations === 0) faults.push("no rql view");
  return faults;
}

// ---- the cases

type ValueType = "text" | "integer" | "number" | "boolean" | "timestamp";
const ORDERED_TYPES: readonly ValueType[] = ["text", "integer", "number", "timestamp"];
const VALUE_TYPES: readonly ValueType[] = [...ORDERED_TYPES, "boolean"];

interface Case {
  text: string;
  /** True for a query written from the catalog, false for a changed one. */
  written: boolean;
  options: Parameters<typeof compileRql>[1];
}

function makeCase(seed: number, index: number): Case {
  const random = randomOf(seed, index);
  const written = index % 2 === 0;
  const query = writeQuery(random);
  return {
    text: written ? query : change(query, random),
    written,
    options: { now: NOW, properties: "any", ...(random.chance(0.3) ? { console: true } : {}) },
  };
}

interface Random {
  /** A whole number from 0 to `n - 1`. */
  int(n: number): number;
  chance(p: number): boolean;
  pick<T>(items: readonly T[]): T;
}

/** A small seeded generator (mulberry32) for one case. */
function randomOf(seed: number, index: number): Random {
  let state = (seed + Math.imul(index + 1, 0x9e3779b1)) >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  return { int, chance: (p) => next() < p, pick: (items) => items[int(items.length)] };
}

// ---- queries written from the catalog

const TEXTS = ["a", "chat", "gpt-4o", "it's", "100%", "x y", ""];
const KEYS = ["plan", "gen_ai.request.model", "it's", "x y"];
const TIMES = ["2026-11-01", "2026-11-20T00:00:00Z", "2026-11-25T08:30:00+01:00"];
const INTERVALS = ["5 minutes", "1 hour", "1 day", "1 week"];
const COMPARE = ["=", "!=", "<>", "<", "<=", ">", ">="];

interface Scope {
  random: Random;
  table: RqlTable;
}

function writeQuery(random: Random): string {
  const table = random.pick(RQL_TABLES);
  const row: Scope = { random, table };
  const depth = random.int(3);
  const shape = random.pick(["rows", "rows", "groups", "groups", "total", "star"] as const);
  const columns: string[] = [];
  let groupBy = "";
  let having = "";
  if (shape === "star") {
    columns.push("*");
  } else if (shape === "rows") {
    const count = 1 + random.int(4);
    for (let i = 0; i < count; i += 1) {
      const value = write(row, random.pick(VALUE_TYPES), depth);
      columns.push(random.chance(0.3) ? `${value} as v${i}` : value);
    }
  } else {
    if (shape === "groups") {
      const keys = 1 + random.int(2);
      for (let i = 0; i < keys; i += 1) {
        const key = random.chance(0.3)
          ? `time_bucket(${quote(random.pick(INTERVALS))}, ${timeOf(row)})`
          : columnOf(row, random.pick(["text", "text", "boolean", "integer"] as const));
        columns.push(key ?? timeOf(row));
      }
      groupBy = ` group by ${columns.map((_, i) => i + 1).join(", ")}`;
    }
    const count = 1 + random.int(3);
    for (let i = 0; i < count; i += 1) {
      const value = writeAggregate(row, depth);
      columns.push(random.chance(0.3) ? `${value} as a${i}` : value);
    }
    if (shape === "groups" && random.chance(0.3)) {
      having = ` having ${random.pick(["count(*)", `sum(${write(row, "integer", 0)})`])} ${random.pick(COMPARE)} ${random.int(100)}`;
    }
  }
  const where = random.chance(0.6) ? ` where ${write(row, "boolean", depth)}` : "";
  const order = random.chance(0.4)
    ? ` order by ${shape === "star" ? timeOf(row) : 1 + random.int(columns.length)}${random.pick(["", " asc", " desc", " desc nulls last"])}`
    : "";
  const limit = random.chance(0.4) ? ` limit ${random.pick([1, 10, 100, 1000, 5000])}` : "";
  const distinct = shape === "rows" && random.chance(0.1) ? "distinct " : "";
  const query = `select ${distinct}${columns.join(", ")} from ${table.name}${where}${groupBy}${having}${order}${limit}`;
  if (random.chance(0.1)) return `${query} -- the newest rows`;
  return random.chance(0.1) ? query.replace(" from ", " /* by table */ from ") : query;
}

/** An expression of `type` over the columns of the table. */
function write(scope: Scope, type: ValueType, depth: number): string {
  const { random, table } = scope;
  const leaf = depth <= 0 || random.chance(0.3);
  const inner = (of: ValueType) => write(scope, of, depth - 1);
  const column = columnOf(scope, type);
  const has = (of: string) => table.columns.some((found) => found.type === of);
  switch (type) {
    case "text": {
      const options = [column ?? quote(random.pick(TEXTS)), quote(random.pick(TEXTS))];
      if (has("attributes")) options.push(`attributes[${quote(random.pick(KEYS))}]`);
      if (has("properties")) options.push(`properties[${quote(random.pick(KEYS))}]`);
      if (!leaf) options.push(`coalesce(${inner("text")}, ${inner("text")})`);
      return random.pick(options);
    }
    case "integer": {
      const options = [column ?? "1", String(random.pick([0, 1, 7, 100, 86400000]))];
      if (!leaf) {
        options.push(`(${inner("integer")} ${random.pick(["+", "-", "*"])} ${inner("integer")})`);
        options.push(`- ${inner("integer")}`);
      }
      return random.pick(options);
    }
    case "number": {
      const options = [column ?? "0.5", random.pick(["0.5", "1.5", ".25", "100.0"])];
      if (!leaf) {
        options.push(
          `(${inner("number")} ${random.pick(["+", "-", "*", "/"])} ${inner("integer")})`,
        );
        options.push(`coalesce(${inner("number")}, ${inner("number")})`);
      }
      return random.pick(options);
    }
    case "timestamp": {
      const options = [column ?? timeOf(scope)];
      if (!leaf)
        options.push(`time_bucket(${quote(random.pick(INTERVALS))}, ${inner("timestamp")})`);
      return random.pick(options);
    }
    case "boolean": {
      const lists = table.columns.filter((found) => found.type === "text_list");
      const options = [
        `${write(scope, "text", 0)} = ${quote(random.pick(TEXTS))}`,
        `${write(scope, "number", 0)} ${random.pick(COMPARE)} ${random.int(1000)}`,
        `${write(scope, "text", 0)} is ${random.chance(0.5) ? "not " : ""}null`,
        `${write(scope, "timestamp", 0)} ${random.pick(COMPARE)} ${quote(random.pick(TIMES))}`,
      ];
      if (column) options.push(column);
      if (lists.length)
        options.push(`contains(${random.pick(lists).name}, ${quote(random.pick(TEXTS))})`);
      if (!leaf) {
        options.push(`(${inner("boolean")} ${random.pick(["and", "or"])} ${inner("boolean")})`);
        options.push(`not ${inner("boolean")}`);
        options.push(`${inner("text")} ${random.pick(["like", "not like", "ilike"])} 'a%'`);
        options.push(`${inner("text")} in (${TEXTS.slice(0, 1 + random.int(4)).map(quote)})`);
        options.push(`${inner("integer")} between ${random.int(10)} and ${10 + random.int(1000)}`);
      }
      return random.pick(options);
    }
  }
}

/** An aggregate over the rows of the table. */
function writeAggregate(row: Scope, depth: number): string {
  const { random } = row;
  const amount = () => write(row, random.pick(["integer", "number"] as const), depth);
  return random.pick([
    () => "count(*)",
    () => `count(${random.chance(0.3) ? "distinct " : ""}${write(row, "text", depth)})`,
    () => `count_distinct(${write(row, "text", depth)})`,
    () => `sum(${amount()})`,
    () => `avg(${amount()})`,
    () => `${random.pick(["min", "max"])}(${write(row, random.pick(ORDERED_TYPES), depth)})`,
    () => `${random.pick(["p50", "p90", "p95", "p99"])}(${amount()})`,
    () => `percentile(${amount()}, ${random.pick(["0", "0.25", "0.999", "1"])})`,
    () => `rate(${write(row, "boolean", depth)})`,
    () => `count_if(${write(row, "boolean", depth)})`,
    () => `coalesce(sum(${amount()}), 0)`,
  ])();
}

function columnOf(scope: Scope, type: string): string | undefined {
  const found = scope.table.columns.filter((column) => column.type === type);
  return found.length ? scope.random.pick(found).name : undefined;
}

/** A column of the table that holds a time: each table has one. */
function timeOf(scope: Scope): string {
  return columnOf(scope, "timestamp") ?? scope.table.timeColumn;
}

function quote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

// ---- changed queries

/** The tokens a change inserts: the words and the signs of SQL, and the starts of its quotes. */
const INSERTED = [
  ..."()[],.;*-+/=<>'\"$".split(""),
  ..."not and or select from where group by order limit as union join null true is in".split(" "),
  "$$",
  "$1",
  "e'",
  "--",
  "/*",
  "*/",
  "::",
  "||",
  "1",
  "0.5",
  "1e3",
  "x",
  " ",
  "\n",
  "\t",
];

/** The lengths of a long run of one token: the longest fills the text to its cap. */
const LONG_RUNS = [200, 500, 1_000, 1_500, 1_900, RQL_LIMITS.maxTextChars];
/** The tokens of a long run: the signs, brackets and words that can stand many times in a row. */
const LONG_UNITS = ["(", ")", "[", "]", "-", "+", "not", " "];

/** The query with a long run of one token, or with one to three small changes of its tokens. */
function change(query: string, random: Random): string {
  const tokens = query.match(/'[^']*'|[A-Za-z_][A-Za-z0-9_]*|\d+(?:\.\d+)?|\s+|[^\s]/g) ?? [];
  const long = random.chance(0.1);
  const changes = long ? 1 : 1 + random.int(3);
  for (let i = 0; i < changes; i += 1) {
    const at = random.int(tokens.length + 1);
    const other = random.int(tokens.length + 1);
    const kind = random.pick(["delete", "repeat", "swap", "insert", "insert", "run"] as const);
    switch (long ? "run" : kind) {
      case "delete":
        tokens.splice(at, 1 + random.int(3));
        break;
      case "repeat":
        tokens.splice(at, 0, ...tokens.slice(at, at + 1 + random.int(3)));
        break;
      case "swap":
        if (at < tokens.length && other < tokens.length)
          [tokens[at], tokens[other]] = [tokens[other], tokens[at]];
        break;
      case "insert":
        tokens.splice(at, 0, random.pick(INSERTED));
        break;
      case "run": {
        // A run of one token, alone or after another token.
        const length = long ? random.pick(LONG_RUNS) : 2 + random.int(60);
        const unit = random.pick(long ? LONG_UNITS : INSERTED);
        const spaced = /\w$/.test(unit) || random.chance(0.5) ? `${unit} ` : unit;
        const lead = random.chance(0.5) ? random.pick(INSERTED) : "";
        tokens.splice(at, 0, lead, spaced.repeat(length));
        break;
      }
    }
  }
  // A long run can pass the length cap: the text ends at the cap, or just after it.
  const text = tokens.join("");
  return text.slice(0, RQL_LIMITS.maxTextChars + (random.chance(0.1) ? 1 : 0));
}
