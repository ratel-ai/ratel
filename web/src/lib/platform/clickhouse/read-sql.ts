import type { ClickHouseClient, ClickHouseSettings } from "@clickhouse/client";

/**
 * A small builder of ClickHouse SQL for the trace reads (ADR-0025): text and values stay apart.
 * Each value in a `ch` template is a typed query parameter (`{p0:String}`), never text in the
 * query. A nested `ch` fragment keeps its own values; `raw` is fixed text, for names and numbers
 * the code chose.
 */
export class ChSql {
  constructor(readonly parts: readonly ChPart[]) {}
}

type ChPart = string | ChSql | ChParam;

class ChParam {
  constructor(
    readonly value: unknown,
    readonly type: string,
  ) {}
}

/** A value with an explicit ClickHouse type. */
export function param(value: unknown, type: string): ChParam {
  return new ChParam(value, type);
}

/** Fixed SQL text. Never a caller's value. */
export function raw(text: string): ChSql {
  return new ChSql([text]);
}

/** A SQL fragment: each interpolated value is a parameter, each fragment is kept as is. */
export function ch(strings: TemplateStringsArray, ...values: unknown[]): ChSql {
  const parts: ChPart[] = [];
  strings.forEach((text, index) => {
    parts.push(text);
    if (index < values.length) parts.push(asPart(values[index]));
  });
  return new ChSql(parts);
}

/** The fragments joined by `separator`. */
export function join(fragments: readonly ChSql[], separator: string): ChSql {
  const parts: ChPart[] = [];
  fragments.forEach((fragment, index) => {
    if (index > 0) parts.push(separator);
    parts.push(fragment);
  });
  return new ChSql(parts);
}

/** The conditions that are given, joined by AND; undefined when none is. */
export function and(...conditions: (ChSql | undefined | null | false)[]): ChSql | undefined {
  const given = conditions.filter((condition): condition is ChSql => condition instanceof ChSql);
  if (given.length === 0) return undefined;
  if (given.length === 1) return given[0];
  return ch`(${join(
    given.map((condition) => ch`(${condition})`),
    " AND ",
  )})`;
}

/** The conditions that are given, joined by OR; undefined when none is. */
export function or(...conditions: (ChSql | undefined)[]): ChSql | undefined {
  const given = conditions.filter((condition): condition is ChSql => condition !== undefined);
  if (given.length === 0) return undefined;
  return ch`(${join(
    given.map((condition) => ch`(${condition})`),
    " OR ",
  )})`;
}

/** A WHERE condition: the given ones, or `1` (true). */
export function all(...conditions: (ChSql | undefined | null | false)[]): ChSql {
  return and(...conditions) ?? raw("1");
}

function asPart(value: unknown): ChPart {
  if (value instanceof ChSql || value instanceof ChParam) return value;
  if (value instanceof Date) return new ChParam(value, "DateTime64(6, 'UTC')");
  if (typeof value === "string") return new ChParam(value, "String");
  if (typeof value === "boolean") return new ChParam(value, "Bool");
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`not a finite number: ${value}`);
    return new ChParam(value, "Float64");
  }
  if (Array.isArray(value)) {
    if (value.every((item) => typeof item === "number" && Number.isSafeInteger(item))) {
      return new ChParam(value, "Array(Int64)");
    }
    if (value.every((item) => typeof item === "string")) return new ChParam(value, "Array(String)");
  }
  throw new Error(`no ClickHouse type for the value ${String(value)}`);
}

/** The query text and its parameters. */
export function render(query: ChSql): { query: string; params: Record<string, unknown> } {
  const params: Record<string, unknown> = {};
  let next = 0;
  const walk = (fragment: ChSql): string =>
    fragment.parts
      .map((part) => {
        if (typeof part === "string") return part;
        if (part instanceof ChSql) return walk(part);
        const name = `p${next++}`;
        params[name] = paramValue(part.value);
        return `{${name}:${part.type}}`;
      })
      .join("");
  return { query: walk(query), params };
}

function paramValue(value: unknown): unknown {
  if (value instanceof Date) return chDateTime(value);
  return value;
}

/** A time as ClickHouse `DateTime64(6, 'UTC')` text. */
export function chDateTime(value: Date): string {
  return value.toISOString().replace("T", " ").replace("Z", "");
}

/** A ClickHouse `DateTime64` value of a JSON row as a Date. */
export function fromChDateTime(value: string): Date {
  return new Date(`${value.replace(" ", "T")}Z`);
}

/** Same, for a column that can be null. */
export function fromChDateTimeOrNull(value: string | null | undefined): Date | null {
  return value == null ? null : fromChDateTime(value);
}

/**
 * The output settings of each trace read: 64-bit integers and decimals as JSON numbers, a decimal
 * with all its digits (`0.012000`, as Postgres writes `numeric(12, 6)`), and a LEFT JOIN with no
 * match gives NULL, as in Postgres.
 */
const READ_SETTINGS = {
  output_format_json_quote_64bit_integers: 0,
  output_format_json_quote_decimals: 0,
  output_format_decimal_trailing_zeros: 1,
  join_use_nulls: 1,
} as const;

/**
 * For a query that can work for longer than the client waits for an answer
 * (`telemetry.clickhouse.requestTimeoutMs`, 30 s): the server sends its progress while it works.
 * Each one is a header, and Node takes 16 KB of them: with this interval, about half an hour.
 */
export const SENDS_PROGRESS: ClickHouseSettings = {
  send_progress_in_http_headers: 1,
  http_headers_progress_interval_ms: "20000",
};

/** The rows of a query, as JSON objects. */
export async function chRows<T>(
  client: ClickHouseClient,
  query: ChSql,
  settings: ClickHouseSettings = {},
): Promise<T[]> {
  const { query: text, params } = render(query);
  const result = await client.query({
    query: text,
    query_params: params,
    format: "JSONEachRow",
    clickhouse_settings: { ...READ_SETTINGS, ...settings },
  });
  return result.json<T>();
}
