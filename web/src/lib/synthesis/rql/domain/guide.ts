import { QUERY_VERSION } from "@/lib/contracts/query";
import { RQL_FUNCTIONS, RQL_TABLES, type RqlColumn } from "./catalog";
import { RQL_LIMITS } from "./limits";
import { RQL_VERSION } from "./version";

/**
 * What a model needs before its first query, in as few tokens as possible: the tables and their
 * columns, the values of the closed columns, the functions, and what differs from SQL and
 * ClickHouse. The names come from the catalog. `describeRqlSchema` has the descriptions too, and
 * is about six times longer.
 */

const SYNTAX = [
  "One SELECT from one table. There is no JOIN, UNION, WITH, CASE, INTERVAL, cast or now(). One subquery in FROM is permitted, with a name: from (select ...) as s.",
  `The params of run_rql are text (the query), since and until. The window comes from since and until, not from the query: 2026-11-01T00:00:00Z, at most ${RQL_LIMITS.maxWindowDays} days. Without them it is the last ${RQL_LIMITS.defaultWindowHours} hours. In a query, compare a timestamp with a text: '2026-11-01T00:00:00Z'.`,
  `query_monitoring takes since and until too, and the query as an object: ${JSON.stringify({ version: QUERY_VERSION, kind: "sql", rqlVersion: RQL_VERSION, text: "select ..." })}.`,
  "Count rows with count(*), and the rows of a condition with count_if(condition).",
  "The size of a time bucket is a text and comes first: time_bucket('1 hour', started_at).",
  "Test a text_list with contains(tools, 'name'), and group by its values with each(tools).",
  "On events, read a span attribute with attributes['key']: the tool of a tool_call span is attributes['gen_ai.tool.name'], and the type of an error is attributes['error.type']. With content access, a select also reads a key of the project's own, but WHERE and GROUP BY do not.",
  "With no content access, events reads only the keys in safeAttributeKeys of describe_rql_schema and the indexed trace properties. Name the columns: select * from events is refused.",
  "No column has the text of an error. Select trace_id and span_id: get_span shows the error type of one span and, when the project permits content, its message, stack trace, attributes and tool result.",
  "This is enough to write a query. Call describe_rql_schema only for the meaning of a column or for the names that properties['name'] reads.",
];

const EXAMPLES = [
  "select tool, count(*) as calls, count_if(status = 'error') as failed from tool_calls group by tool order by failed desc limit 10",
  "select time_bucket('1 hour', started_at) as hour, count(*) as runs, rate(has_error) as error_rate, p95(duration_ms) as p95 from traces group by hour order by hour",
  "select trace_id, span_id, name, attributes['error.type'] as error_type from events where status = 'error' order by started_at desc limit 20",
];

/** The guide at `now`: the reader needs the time to give a window. */
export function rqlGuide(now: Date = new Date()): string {
  return [
    "RQL tables. A column with no type is text.",
    ...RQL_TABLES.map(
      (table) =>
        `- ${table.name}(${table.columns.map(columnText).join(", ")}) ${firstClause(table.description)}.`,
    ),
    ...RQL_TABLES.flatMap((table) =>
      table.columns.flatMap(({ name, values }) =>
        values ? [`${table.name}.${name} is ${oneOf(values)}.`] : [],
      ),
    ),
    `The time of a row: ${RQL_TABLES.filter((table) => table.grain === "rows")
      .map((table) => `${table.name}.${table.timeColumn}`)
      .join(", ")}.`,
    `Functions, and no others: ${RQL_FUNCTIONS.map((fn) => fn.signature).join("; ")}.`,
    ...SYNTAX,
    `The time now is ${now.toISOString().replace(/\.\d+Z$/, "Z")}.`,
    "Examples:",
    ...EXAMPLES,
  ].join("\n");
}

function columnText({ name, type }: RqlColumn): string {
  return type === "text" ? name : `${name} ${type}`;
}

/** What one row is: the description up to its first detail. */
function firstClause(description: string): string {
  return description.split(/[:.,]/, 1)[0];
}

function oneOf(values: readonly string[]): string {
  const quoted = values.map((value) => `'${value}'`);
  return [quoted.slice(0, -1).join(", "), quoted.at(-1)].filter(Boolean).join(" or ");
}
