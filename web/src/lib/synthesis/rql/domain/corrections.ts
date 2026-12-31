import type { ParsedExpr } from "./ast";
import { type RqlTable, type RqlType, rqlTable } from "./catalog";

/**
 * What to write in place of a name or a form that RQL does not have: the start of the fix of an
 * error. A plain other name of a column is a hint of the catalog (`RqlColumn.hints`). Here is what
 * a hint cannot say: a value that an expression or another table has, a value that RQL does not
 * have, and the calls and forms of Postgres and ClickHouse.
 */

/** A table of the catalog, or the rows of a subquery (`check.ts`). */
type Source = Pick<RqlTable, "columns" | "timeColumn"> & { grain: RqlTable["grain"] | "derived" };

/** The names of the text of an error. RQL has no column for it. */
const ERROR_TEXT_NAMES = new Set([
  "error_message",
  "error_msg",
  "error_text",
  "error_description",
  "exception_message",
  "status_message",
  "status_description",
]);
const ERROR_TEXT_FIX =
  "RQL has no column for the text of an error. attributes['error.type'] on the table events has its type. get_span, or the page of the span, shows what Ratel has of one span: its error type and, when the project permits content, its message and stack trace, its attributes and its tool result.";

/** The names that an attribute of the table events has. */
const ATTRIBUTE_NAMES: Readonly<Record<string, string>> = {
  tool: "attributes['gen_ai.tool.name']",
  tool_name: "attributes['gen_ai.tool.name']",
  error_type: "attributes['error.type']",
};
const ROOT_NAMES = new Set(["root_name", "root_span_name", "trace_name"]);
const ROOT_NAME_FIX =
  "The name of a run is the column name on the table events, where parent_span_id is null.";

/** The time functions of ClickHouse and Postgres with the size of their bucket; null when an argument gives it. */
const BUCKETS: Readonly<Record<string, string | null>> = {
  tostartofminute: "1 minute",
  tostartoffiveminute: "5 minutes",
  tostartoffiveminutes: "5 minutes",
  tostartoftenminutes: "10 minutes",
  tostartoffifteenminutes: "15 minutes",
  tostartofhour: "1 hour",
  tostartofday: "1 day",
  tostartofweek: "1 week",
  tomonday: "1 week",
  todate: "1 day",
  date: "1 day",
  to_char: null,
  date_trunc: null,
  date_bin: null,
  tostartofinterval: null,
};
/** In place of a size that RQL does not have or cannot read: a size of our own would change the answer. */
const ANY_SIZE = "<n> minute|hour|day|week";
const BUCKET_SIZE = /^\s*(?:(\d{1,4})\s*)?(minute|hour|day|week)s?\s*$/i;

/** How to read a column name that the table does not have, or undefined when a hint or a near name says it. */
export function columnCorrection(name: string, table: Source): string | undefined {
  const wanted = name.toLowerCase();
  // A subquery has its own names: only the caller's near name can help.
  if (table.grain === "derived") return undefined;
  if (ERROR_TEXT_NAMES.has(wanted)) return ERROR_TEXT_FIX;
  if (table.columns.some((column) => column.hints?.includes(wanted))) return undefined;
  if (ROOT_NAMES.has(wanted)) return ROOT_NAME_FIX;
  if (!Object.hasOwn(ATTRIBUTE_NAMES, wanted)) return undefined;
  const attribute = ATTRIBUTE_NAMES[wanted];
  return table.columns.some((column) => column.type === "attributes")
    ? `Read it with ${attribute}.`
    : `Read it with ${attribute} on the table events.`;
}

/** The `time_bucket` call for a time function that RQL does not have, or undefined for another function. */
export function timeFunctionCorrection(
  name: string,
  args: readonly ParsedExpr[],
  table: Source,
): string | undefined {
  if (!Object.hasOwn(BUCKETS, name)) return undefined;
  if (
    ["todate", "date"].includes(name) &&
    args.length > 0 &&
    args.every((a) => a.kind === "string")
  )
    return "Compare a timestamp with a text like '2026-11-01T00:00:00Z', with no function.";
  return `Use ${timeBucketCall(args, table, BUCKETS[name])}.`;
}

/**
 * A correct `time_bucket` call from the arguments of a wrong one. `size` is the size that the name of
 * the function gives. Without it, the size is the one that an argument gives as a text.
 */
export function timeBucketCall(
  args: readonly ParsedExpr[],
  table: Source,
  size: string | null = null,
): string {
  const names = args.flatMap((arg) => (arg.kind === "column" ? [arg.name] : []));
  const time = timeColumnOf(table, names);
  const others = args.filter((arg) => arg.kind !== "column" || arg.name !== time);
  const given = others
    .map((arg) => (arg.kind === "string" ? bucketSize(arg.value) : undefined))
    .find(Boolean);
  const computed = others.some((arg) => arg.kind === "call" || arg.kind === "binary");
  return `time_bucket('${size ?? given ?? (others.length > 0 ? ANY_SIZE : "1 hour")}', ${names.length === 0 && computed ? "x" : time})`;
}

/**
 * The RQL form of what a text that does not parse tried to write, or an empty text. It gives a call
 * only for columns that the table has. A text with a subquery gets none: its names are not known here.
 */
export function syntaxCorrection(text: string): string {
  const code = text
    .replace(/'[^']*'/g, "''")
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ");
  const table = rqlTable(/\bfrom\s+(\w+)/i.exec(code)?.[1]?.toLowerCase() ?? "");
  if (!table || /\bfrom\s*\(/i.test(code)) return "";
  const has = (name: string, ...types: RqlType[]) =>
    table.columns.some((column) => column.name === name && types.includes(column.type));

  const contains = /\b(\w+)\s+(not\s+)?contains\s+(?![\s(])/i.exec(code);
  if (contains && has(contains[1], "text_list"))
    return `Write ${contains[2] ? "not " : ""}contains(${contains[1]}, 'value').`;

  const bucket = /\btime_bucket\s*\(\s*(\d{1,4}\s*[a-z]+)\s*(?:,\s*(\w+))?/i.exec(code);
  if (bucket) {
    const size = bucketSize(bucket[1]);
    return size ? `Write time_bucket('${size}', ${timeColumnOf(table, [bucket[2]])}).` : "";
  }

  const quantile = /\bquantile\w*\s*\(\s*(0?\.\d{1,6})\s*\)\s*\(\s*(\w+)\s*\)/i.exec(code);
  if (quantile && has(quantile[2], "integer", "number"))
    return `Write percentile(${quantile[2]}, ${Number(quantile[1])}).`;

  const start = /\btostartofinterval\s*\(\s*(\w+)\s*,\s*interval\s+(\d{1,4}\s*[a-z]+)/i.exec(code);
  if (start)
    return `Write time_bucket('${bucketSize(start[2]) ?? ANY_SIZE}', ${timeColumnOf(table, [start[1]])}).`;

  return /\binterval\s+\d/i.test(code)
    ? "RQL has no INTERVAL: the caller gives the window, not the query. In WHERE, compare a timestamp with a text like '2026-11-01T00:00:00Z'."
    : "";
}

/** `6 hours` for a size of `time_bucket`, or for a unit alone (`hour`); undefined for another text. */
function bucketSize(text: string): string | undefined {
  const match = BUCKET_SIZE.exec(text);
  if (!match) return undefined;
  const count = Number(match[1] ?? 1);
  return count < 1 ? undefined : `${count} ${match[2].toLowerCase()}${count === 1 ? "" : "s"}`;
}

/** The first of `names` that is a timestamp of the table, or else the time of a row that a query can name. */
function timeColumnOf(table: Source, names: readonly (string | undefined)[] = []): string {
  const times = table.columns.filter((column) => column.type === "timestamp");
  return (
    times.find((column) => names.includes(column.name)) ??
    times.find((column) => column.name === table.timeColumn) ??
    times[0] ?? { name: "x" }
  ).name;
}
