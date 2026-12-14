import { type SQL, sql } from "drizzle-orm";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import * as fromClickHouse from "@/lib/synthesis/traces/clickhouse/readers";
import {
  type CommitTraces,
  filterCommits,
} from "@/lib/synthesis/traces/clickhouse/trace-filter-sql";
import type { TraceFacetValue } from "@/lib/synthesis/traces/queries";
import { resolveTraceRange } from "@/lib/synthesis/traces/view";

/**
 * Property filters on the Sessions and Turns lists (RC-505). Every filter and every facet value reads the
 * per-trace rollup, never the spans: the ClickHouse `traces` table (`clickhouse/trace-filter-sql.ts`,
 * `clickhouse/readers.ts`).
 *
 * Values of one property are alternatives (OR); properties combine (AND).
 */
export interface TraceFilter {
  models?: readonly string[];
  tools?: readonly string[];
  services?: readonly string[];
  environments?: readonly string[];
  /** Agents of the trace's spans (`agent_key`), behind `cloud-project-entities` (RC-790). */
  agents?: readonly string[];
  /** MCP servers of the trace's spans (`mcp_server`), behind `cloud-project-entities` (RC-790). */
  mcpServers?: readonly string[];
  /** End users of the trace (`end_user_id`). */
  users?: readonly string[];
  /** Sessions of the trace (`session_id`). */
  sessions?: readonly string[];
  /**
   * Tasks (Agent health workflow ids) the trace ran in: a run of the task (`trace_turns.workflow_id`)
   * is the trace's `otlp:<trace id>` turn, or holds an event of the trace. ClickHouse's `trace_tasks`
   * holds each trace's tasks (`clickhouse/trace-filter-sql.ts`).
   */
  tasks?: readonly string[];
  /**
   * Commits of the trace, by full sha (RAT-2217): its `trace_commits` row (one per trace)
   * names one of them. A trace with no row has no commit.
   */
  commits?: readonly string[];
  /** "failed": any span reported an error; "ok": none did. */
  status?: "failed" | "ok";
  minCostUsd?: number;
  minTokens?: number;
  /**
   * Indexed trace properties (ADR-0012), by name: one of the values of each name. A name that is
   * not indexed has no stored values, so it keeps no trace: `runQuery` refuses it first.
   */
  properties?: Readonly<Record<string, readonly string[]>>;
  /**
   * Indexed trace properties the trace has no value of. A group-by's "no value" group is this
   * filter; like `properties`, a name that is not indexed is refused first.
   */
  withoutProperties?: readonly string[];
  /**
   * The trace has no end user, no session, or ran in no task: the "no value" group of a group-by
   * of the kinds (RTL-398).
   */
  without?: readonly ("user" | "session" | "task")[];
  /** More clauses that must match too, also on the same property. */
  and?: readonly TraceFilter[];
}

export type TraceFilterFacetKey = "model" | "tool" | "service" | "environment";
/** The facets `cloud-project-entities` adds (RC-790). */
export type TraceEntityFacetKey = "agent" | "server";
/** The facets of a trace's code (RAT-2217): the `release` property and the commit. */
export type TraceReleaseFacetKey = "release" | "commit";
/** `agent` and `server` are present only when the entity filters are on; `release` and `commit` only when asked. */
export type TraceFilterFacets = Record<TraceFilterFacetKey, TraceFacetValue[]> &
  Partial<Record<TraceEntityFacetKey | TraceReleaseFacetKey, TraceFacetValue[]>>;

export interface TraceFilterFacetOptions {
  /** `cloud-project-entities`: also read the agent and MCP server values. Off, the query is as before. */
  entities?: boolean;
  /**
   * Also read the releases (the `release` property) and the commits (`trace_commits`), newest
   * first; a commit's label is its tag (`ref`), else its short sha. Off, the query is as before.
   */
  releases?: boolean;
}

export interface TraceFilterWindow {
  since?: Date;
  until?: Date;
}

/** Values offered per property: the most frequent in the window. */
export const TRACE_FILTER_FACET_LIMIT = 50;
export const EMPTY_TRACE_FILTER_FACETS: TraceFilterFacets = {
  model: [],
  tool: [],
  service: [],
  environment: [],
};
const FACET_KEYS: readonly TraceFilterFacetKey[] = ["model", "tool", "service", "environment"];
const ENTITY_FACET_KEYS: readonly TraceEntityFacetKey[] = ["agent", "server"];
const RELEASE_FACET_KEYS: readonly TraceReleaseFacetKey[] = ["release", "commit"];
/** How long a commit's label is when no tag names it. */
const SHORT_SHA = 7;

/**
 * The traces of each commit sha a filter names, for its ClickHouse condition
 * (`clickhouse/trace-filter-sql.ts`): `trace_commits` is a Postgres table, so the read of a
 * filter with commits takes two steps, the trace ids here and the rows from ClickHouse. Empty
 * when the filter names no commit.
 */
export async function commitTracesOf(
  projectId: string,
  filter: TraceFilter | undefined,
  db: Pick<ReturnType<typeof getDb>, "select">,
): Promise<CommitTraces> {
  const shas = filterCommits(filter);
  if (shas.length === 0) return new Map();
  const rows = await db
    .select({ sha: sql<string>`c.sha`, traceId: sql<string>`c.trace_id` })
    .from(sql`trace_commits c`)
    .where(sql`c.project_id = ${projectId} and c.sha = any(${textArray(shas)})`);
  const out = new Map<string, string[]>();
  for (const row of rows) out.set(row.sha, [...(out.get(row.sha) ?? []), row.traceId]);
  return out;
}

/**
 * Each property's values in the window, most traces first: one query on the ClickHouse `traces`
 * rollup. The commits are two steps: the project's `trace_commits` rows from Postgres, counted on
 * the window's traces in ClickHouse.
 */
export async function getTraceFilterFacets(
  projectId: string,
  window: TraceFilterWindow,
  db: Pick<ReturnType<typeof getDb>, "execute"> = getDb(),
  limit = TRACE_FILTER_FACET_LIMIT,
  options: TraceFilterFacetOptions = {},
): Promise<TraceFilterFacets> {
  const clickHouse = await telemetryReadClient();
  const [facetRows, commits] = await Promise.all([
    fromClickHouse.listTraceFacetRows(clickHouse, projectId, window, limit, options),
    options.releases
      ? db
          .execute(
            sql`select c.trace_id, c.sha, c.ref from trace_commits c where c.project_id = ${projectId}`,
          )
          .then((result) =>
            rowsOf<{ trace_id: string; sha: string; ref: string | null }>(result).map((row) => ({
              traceId: row.trace_id,
              sha: row.sha,
              ref: row.ref,
            })),
          )
      : Promise.resolve([]),
  ]);
  const rows = options.releases
    ? [
        ...facetRows,
        ...(await fromClickHouse.commitFacetRows(clickHouse, projectId, window, limit, commits)),
      ]
    : facetRows;
  const keys = [
    ...FACET_KEYS,
    ...(options.entities ? ENTITY_FACET_KEYS : []),
    ...(options.releases ? RELEASE_FACET_KEYS : []),
  ];
  const facets = Object.fromEntries(
    keys.map((key) => [key, [] as TraceFacetValue[]]),
  ) as TraceFilterFacets;
  for (const row of rows) {
    const count = Number(row.count);
    facets[row.facet as keyof TraceFilterFacets]?.push(
      row.facet === "commit"
        ? { value: row.value, label: row.label ?? row.value.slice(0, SHORT_SHA), count }
        : { value: row.value, count },
    );
  }
  return facets;
}

function rowsOf<Row>(result: unknown): Row[] {
  return ((result as { rows?: Row[] }).rows ?? (result as Row[])) as Row[];
}

/**
 * The window of the Sessions facet values. Sessions have no time window of
 * their own, so they take the Turns tab's default range: the two bars then
 * offer the same values, and the facet query never reads the whole retained
 * rollup.
 */
export function defaultTraceFilterFacetWindow(now: Date): TraceFilterWindow {
  const { since, until } = resolveTraceRange({}, now);
  return { since, until };
}

function textArray(values: readonly string[]): SQL {
  return sql`array[${sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  )}]::text[]`;
}

/** How a turn of the OTLP lane names its trace: `otlp:<trace id>`. */
const OTLP_KEY = "otlp:";

/**
 * The ids of the tasks the trace of the summary row `alias` ran in, sorted, in Postgres SQL: the
 * group `task` of `SUMMARY_GROUPS` (`metrics/query.ts`), which the scorer source of
 * `views/scorers/metrics` builds on. A row with no summary (a score whose trace is gone) has none.
 */
export function traceTasks(alias: SQL): SQL {
  return sql`array(
    select x.workflow_id from (
      select tt.workflow_id from trace_turns tt
      where tt.project_id = ${alias}.project_id and tt.turn_key = ${OTLP_KEY}::text || ${alias}.trace_id
        and tt.workflow_id is not null
      union
      select tt.workflow_id from trace_events e
      join trace_turn_steps st on st.project_id = e.project_id and st.trace_event_id = e.id
      join trace_turns tt on tt.project_id = st.project_id and tt.id = st.turn_id
      where e.project_id = ${alias}.project_id and e.trace_id = ${alias}.trace_id
        and tt.workflow_id is not null
    ) x order by x.workflow_id)::text[]`;
}
