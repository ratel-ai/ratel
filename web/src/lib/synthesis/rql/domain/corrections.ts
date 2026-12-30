import type { ParsedExpr } from "./ast";
import { type RqlTable, rqlTable } from "./catalog";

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
  "RQL has no column for the text of an error. Find the spans with select trace_id, span_id from events where status = 'error', then read the detail of one with get_span.";

/** The names that an attribute of the table events has. */
const ATTRIBUTE_NAMES: Readonly<Record<string, string>> = {
  tool: "attributes['gen_ai.tool.name']",
  tool_name: "attributes['gen_ai.tool.name']",
  error_type: "attributes['error.type']",
};
const ROOT_NAMES = new Set(["root_name", "root_span_name", "trace_name"]);
const ROOT_NAME_FIX =
  "The name of a run is the column name on the table events, where parent_span_id is null.";

/** The size of the bucket that a function of ClickHouse or Postgres gives. */
const BUCKETS: Readonly<Record<string, string>> = {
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
  to_char: "1 day",
  // The arguments name the size of these.
  date_trunc: "1 hour",
  date_bin: "1 hour",
  tostartofinterval: "1 hour",
};
const BUCKET_SIZE = /^\s*(?:(\d{1,4})\s*)?(minute|hour|day|week)s?\s*$/i;

/** How to read a column name that the table does not have, or undefined when a hint or a near name says it. */
export function columnCorrection(name: string, table: Source): string | undefined {
  const wanted = name.toLowerCase();
  if (ERROR_TEXT_NAMES.has(wanted)) return ERROR_TEXT_FIX;
  if (table.grain === "derived") return undefined;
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
  return `Use ${timeBucketCall(args, table, BUCKETS[name])}.`;
}

/** A correct `time_bucket` call from the arguments of a wrong one: its size and its column, when they fit. */
export function timeBucketCall(
  args: readonly ParsedExpr[],
  table: Source,
  size = "1 hour",
): string {
  const sizes = args.flatMap((arg) => (arg.kind === "string" ? (bucketSize(arg.value) ?? []) : []));
  const column = args.find(
    (arg) =>
      arg.kind === "column" &&
      table.columns.some(({ name, type }) => name === arg.name && type === "timestamp"),
  );
  const time = column?.kind === "column" ? column.name : timeColumnOf(table);
  return `time_bucket('${sizes[0] ?? size}', ${time})`;
}

/** The RQL form of what a text that does not parse tried to write, or an empty text. */
export function syntaxCorrection(text: string): string {
  const code = text.replace(/'[^']*'/g, "''");
  const table = rqlTable(/\bfrom\s+(\w+)/i.exec(code)?.[1]?.toLowerCase() ?? "");
  const time = table ? timeColumnOf(table) : "started_at";

  const contains = /\b([a-z]\w*)\s+contains\s+(?!\()/i.exec(code);
  if (contains) return `Write contains(${contains[1]}, 'value').`;

  const bucket = /\btime_bucket\s*\(\s*(\d{1,4}\s*(?:minute|hour|day|week)s?)\b/i.exec(code);
  if (bucket) return `Write time_bucket('${bucketSize(bucket[1])}', ${time}).`;

  const quantile = /\bquantile\w*\s*\(\s*([\d.]{1,8})\s*\)\s*\(\s*(\w+)\s*\)/i.exec(code);
  if (quantile) return `Write percentile(${quantile[2]}, ${quantile[1]}).`;

  const interval = /\binterval\s+(\d{1,4}\s*[a-z]+)/i.exec(code);
  if (!interval) return "";
  if (/\btostartofinterval\b/i.test(code))
    return `Write time_bucket('${bucketSize(interval[1]) ?? "1 hour"}', ${time}).`;
  return "RQL has no INTERVAL: the caller gives the window (since and until of run_rql). In WHERE, compare a timestamp with a text like '2026-11-01T00:00:00Z'.";
}

/** `6 hour` for a size of `time_bucket`, or for a unit alone (`hour`); undefined for another text. */
function bucketSize(text: string): string | undefined {
  const match = BUCKET_SIZE.exec(text);
  if (!match) return undefined;
  const count = Number(match[1] ?? 1);
  return count < 1 ? undefined : `${count} ${match[2].toLowerCase()}${count === 1 ? "" : "s"}`;
}

/** The time that a query can name: `timeColumn`, or the first timestamp of a table of totals. */
function timeColumnOf(table: Source): string {
  const times = table.columns.filter((column) => column.type === "timestamp");
  return (times.find((column) => column.name === table.timeColumn) ?? times[0])?.name ?? "x";
}
