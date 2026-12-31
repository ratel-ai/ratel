import { z } from "zod";
import { MAX_SQL_TEXT, QUERY_VERSION, type SqlQuery } from "@/lib/contracts/query";
import { loadStoredPropertyNames } from "@/lib/ingest/properties/store";
import { withheldFromKey } from "@/lib/mcp/operations/content-access";
import {
  defaultMonitoringDeps,
  type MonitoringDeps,
  queryRefusal,
  rqlContent,
} from "@/lib/mcp/operations/monitoring/deps";
import { tableSummary } from "@/lib/mcp/operations/monitoring/results";
import { projectScoped } from "@/lib/mcp/operations/params";
import { defineOperation, type McpOperation } from "@/lib/mcp/registry";
import { round, TruncationTracker } from "@/lib/mcp/serialize";
import { resolveWindow, windowParams } from "@/lib/mcp/windows";
import { withStatementTimeout } from "@/lib/platform/db/statement-timeout";
import type { SqlResult } from "@/lib/synthesis/metrics/query";
import {
  describeRqlSchema,
  RQL_LIMITS,
  RQL_VERSION,
  rqlGuide,
  SAFE_ATTRIBUTE_KEYS,
} from "@/lib/synthesis/rql/compile";
import {
  ATTRIBUTE_KEY_LIMITS,
  type AttributeKeys,
  listAttributeKeys,
} from "@/lib/synthesis/traces/attribute-keys";

/**
 * RQL over MCP: `describe_rql_schema` gives the language, `list_attribute_keys` gives the keys
 * that `attributes['key']` reads in the caller's project, `run_rql` runs one query and gives its
 * table. `run_rql` is kind `sql` of the query object, through `runQuery`: the same path as
 * `query_monitoring`. The RQL field of the console reads `list_attribute_keys` for its completion
 * (`listAttributeKeysAction`); the other two have no console action yet (`parity.ts`, `MCP_ONLY`).
 */

/** The window of RQL: its default of 24 hours, and its longest window. */
export const RQL_WINDOW = {
  defaultDays: RQL_LIMITS.defaultWindowHours / 24,
  maxDays: RQL_LIMITS.maxWindowDays,
} as const;

const EXAMPLE_RQL =
  "select model, sum(cost_usd) as cost from events where type = 'llm_call' group by model order by cost desc limit 10";

const ATTRIBUTE_KEYS_HINT =
  "list_attribute_keys gives the keys that attributes['key'] reads in this project.";

export function rqlOperations(deps: MonitoringDeps = defaultMonitoringDeps): McpOperation[] {
  return [
    defineOperation({
      id: "describe_rql_schema",
      domain: "observability",
      title: "Describe the RQL schema",
      description:
        "Gives RQL (Ratel Query Language), the read-only query language over trace data. It lists the tables (events, traces, scores, sessions, users, prompts, tool_calls), their columns, the functions, the operators, the limits, the rules, example queries, and the trace properties of the project: the indexed ones, which properties['name'] reads, and apart the detected ones. Call it before run_rql.",
      keywords: ["rql schema", "rql tables", "query language"],
      scope: "project",
      mutates: false,
      contentAccess: "none",
      params: z.object({ ...projectScoped }),
      async execute(ctx) {
        const { projectId } = ctx;
        // The caller's project only: its indexed properties, and apart the detected ones.
        const properties = await loadStoredPropertyNames(projectId, deps.db());
        return {
          data: { ...describeRqlSchema(properties), safeAttributeKeys: SAFE_ATTRIBUTE_KEYS },
          hint:
            properties.detected.length > 0
              ? `run_rql runs one query. Use only these tables, columns, functions and indexed properties. A detected property must be indexed first: change_trace_property (index) or the project settings. ${ATTRIBUTE_KEYS_HINT}`
              : `run_rql runs one query. Use only these tables, columns and functions. ${ATTRIBUTE_KEYS_HINT}`,
        };
      },
    }),
    defineOperation({
      id: "list_attribute_keys",
      domain: "observability",
      title: "List the span attribute keys",
      description: `Lists the attribute keys of the project's spans: the keys that attributes['key'] reads in RQL. It reads a sample, the newest ${ATTRIBUTE_KEY_LIMITS.sampleSpans} spans of the window. Each key has its span count, its share, its span types and its distinct values. A key shows its most frequent values only when they repeat and the key holds no captured text. Call it before run_rql.`,
      keywords: [
        "attribute keys",
        "span attributes",
        "which attributes exist",
        "gen_ai keys",
        "service.version",
      ],
      scope: "project",
      mutates: false,
      contentAccess: "checked",
      params: z.object({
        ...projectScoped,
        since: windowParams.since.describe(
          `ISO 8601 start of the window. Default: ${RQL_LIMITS.defaultWindowHours} hours before until. The most: ${RQL_LIMITS.maxWindowDays} days. A longer window is cut to ${RQL_LIMITS.maxWindowDays} days.`,
        ),
        until: windowParams.until.describe(
          "ISO 8601 end of the window. Default: now. Give an earlier time to sample older spans.",
        ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(ATTRIBUTE_KEY_LIMITS.maxKeys)
          .default(ATTRIBUTE_KEY_LIMITS.defaultKeys)
          .describe(
            `The most keys to give, the most frequent first (at most ${ATTRIBUTE_KEY_LIMITS.maxKeys}).`,
          ),
      }),
      async execute(ctx, params) {
        const { projectId } = ctx;
        const window = resolveWindow(params, RQL_WINDOW, deps.now());
        // The caller's project only, the newest spans of the window only, under a timeout.
        const read = await withStatementTimeout(
          (db) => listAttributeKeys(projectId, window, db, { keys: params.limit }),
          {
            operation: "mcp_list_attribute_keys",
            db: deps.db(),
            timeoutMs: ATTRIBUTE_KEY_LIMITS.timeoutMs,
          },
        );
        const found = (await withheldFromKey(ctx, deps)) ? withoutCapturedValues(read) : read;
        return {
          data: {
            summary: attributeKeysSummary(found),
            source: "spans",
            sample: found.sample,
            count: found.keys.length,
            keys: found.keys.map(({ key, spans, ...rest }) => ({
              key,
              spans,
              share: round(spans / found.sample.spans),
              ...rest,
            })),
            read: "attributes['key'] on the table events of RQL. The value is text.",
          },
          truncated: found.truncated,
          window: window.toJSON(),
          hint: attributeKeysHint(found, window.clamped),
        };
      },
    }),
    defineOperation({
      id: "run_rql",
      domain: "observability",
      title: "Run an RQL query",
      description:
        "Runs one RQL (Ratel Query Language) SELECT over the trace data of the project and gives a table: the columns, the rows and a cut mark. describe_rql_schema gives the tables and the rules. An error gives a code, a message and a fix.",
      keywords: ["rql", "run rql", "sql over traces", "ad hoc query"],
      guide: rqlGuideFor(deps),
      scope: "project",
      mutates: false,
      contentAccess: "checked",
      params: z.object({
        ...projectScoped,
        text: z
          .string()
          .trim()
          .min(1)
          .max(
            MAX_SQL_TEXT,
            `The RQL text has at most ${MAX_SQL_TEXT} characters. Write a shorter query.`,
          )
          .describe(
            `One RQL SELECT statement, at most ${MAX_SQL_TEXT} characters. Example: ${EXAMPLE_RQL}`,
          ),
        rqlVersion: z
          .int()
          .min(1)
          .optional()
          .describe(`The RQL version of the text. Default: ${RQL_VERSION}, the current version.`),
        since: windowParams.since.describe(
          `ISO 8601 start of the window. Default: ${RQL_LIMITS.defaultWindowHours} hours before until. The most: ${RQL_LIMITS.maxWindowDays} days. A longer window is refused.`,
        ),
        until: windowParams.until,
      }),
      async execute(ctx, params) {
        const { projectId } = ctx;
        const window = resolveWindow(params, RQL_WINDOW, deps.now());
        // No cut: RQL reads a window some minutes over its maximum whole, and refuses a longer one
        // with the limit and the fix.
        const since = window.clamped && params.since ? new Date(params.since) : window.since;
        const query: SqlQuery = {
          version: QUERY_VERSION,
          kind: "sql",
          text: params.text,
          rqlVersion: params.rqlVersion ?? RQL_VERSION,
        };
        const content = await rqlContent(ctx, deps);
        const result = (await deps
          // An agent's run: RQL reads at most `maxWindowDays`, not the console's long range.
          .runQuery(projectId, query, { since, until: window.until, purpose: "agent", content })
          .catch((error: unknown) => {
            throw queryRefusal(error);
          })) as SqlResult;
        const tracker = new TruncationTracker();
        tracker.mark(result.truncated);
        return {
          data: {
            summary: tableSummary(result),
            columns: result.columns,
            rows: result.rows,
            truncated: result.truncated,
          },
          truncated: tracker.value,
          window: { since: since.toISOString(), until: window.until.toISOString() },
          hint: result.truncated
            ? `A cap of Ratel cut the result: the rows of a query with no LIMIT, the most rows (${RQL_LIMITS.maxLimit}), or the size of a cell or of the rows. Add a LIMIT under ${RQL_LIMITS.maxLimit}, a GROUP BY or a shorter window.`
            : "A row is an array in the order of columns.",
        };
      },
    }),
  ];
}

/** The guide of each operation that runs RQL text: `run_rql` and `query_monitoring`. */
export function rqlGuideFor({ now }: MonitoringDeps): McpOperation["guide"] {
  return { id: "rql", text: () => rqlGuide(now()) };
}

function attributeKeysSummary({ sample, keys, truncated }: AttributeKeys): string {
  if (sample.spans === 0) return "No span in the window. Give a longer window.";
  const spans = `${sample.spans} ${sample.spans === 1 ? "span" : "spans"}`;
  const read = sample.complete ? `${spans}.` : `the newest ${spans} of the window.`;
  const cut = truncated ? " The sample has more keys." : "";
  return `${keys.length} attribute ${keys.length === 1 ? "key" : "keys"} in ${read}${cut}`;
}

/** What to do next: how to read a key, and what each cap left out. */
function attributeKeysHint({ sample, keys, truncated }: AttributeKeys, clamped: boolean): string {
  const [first] = keys;
  const lines = first
    ? [
        `Read a key with run_rql: select ${rqlAttribute(first.key)} as value, count(*) as spans from events group by value order by spans desc.`,
      ]
    : ["Send spans first, or give a longer window."];
  if (truncated) lines.push("The result does not show all keys: give a larger limit.");
  if (!sample.complete)
    lines.push(
      `The counts are of the newest ${sample.cap} spans, not of all spans. A key of older spans can be absent: give an earlier until to sample them.`,
    );
  if (clamped)
    lines.push(
      `The window was cut to ${RQL_LIMITS.maxWindowDays} days, the longest window this tool reads.`,
    );
  return lines.join(" ");
}

/** The RQL expression that reads a key: a single quote in the key is doubled. */
function rqlAttribute(key: string): string {
  return `attributes['${key.replaceAll("'", "''")}']`;
}

/** The keys and their counts, with the values of the safe keys only. */
function withoutCapturedValues(found: AttributeKeys): AttributeKeys {
  return {
    ...found,
    keys: found.keys.map(({ values, ...row }) => {
      if (!values) return row;
      const safe = SAFE_ATTRIBUTE_KEYS.some((key) => key === row.key);
      return safe ? { ...row, values } : { ...row, valuesWithheld: "content" };
    }),
  };
}
