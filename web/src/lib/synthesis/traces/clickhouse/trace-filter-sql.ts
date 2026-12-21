import { and, type ChSql, ch, or, param, raw } from "@/lib/platform/clickhouse/read-sql";
import type { TraceFilter } from "../trace-filters";

/**
 * The traces of each commit sha a filter names, read from the Postgres `trace_commits` first
 * (`commitTracesOf` in `../trace-filters.ts`): ClickHouse holds no copy of that table.
 */
export type CommitTraces = ReadonlyMap<string, readonly string[]>;

/**
 * The condition of a trace filter (`TraceFilter`) on the ClickHouse `traces` table, read by bare
 * column names. A task filter reads `trace_tasks`, which holds each trace's tasks from the turn
 * ledger, so no read goes back to Postgres. A commit filter reads
 * the trace ids of `commitTraces`. Values of one property are alternatives (OR); properties
 * combine (AND). Null when it filters nothing.
 */
export function traceFilterCondition(
  projectId: string,
  filter: TraceFilter | undefined,
  commitTraces: CommitTraces = new Map(),
): ChSql | null {
  if (!filter) return null;
  const minCostUsd = atLeast(filter.minCostUsd);
  const minTokens = atLeast(filter.minTokens);
  const minDurationMs = atLeast(filter.minDurationMs);
  const minTtftMs = atLeast(filter.minTtftMs);
  const parts = [
    anyOf("models", filter.models),
    anyOf("tools", filter.tools),
    oneOf("service_name", filter.services),
    oneOf("environment", filter.environments),
    anyOf("agents", filter.agents),
    anyOf("mcp_servers", filter.mcpServers),
    oneOf("end_user_id", filter.users),
    oneOf("session_id", filter.sessions),
    inTasks(projectId, filter.tasks),
    inCommits(filter.commits, commitTraces),
    filter.status === "failed"
      ? raw("has_error")
      : filter.status === "ok"
        ? raw("NOT has_error")
        : undefined,
    minCostUsd !== null ? ch`cost_usd >= ${minCostUsd}` : undefined,
    minTokens !== null ? ch`input_tokens + output_tokens >= ${minTokens}` : undefined,
    minDurationMs !== null ? ch`duration_ms >= ${minDurationMs}` : undefined,
    // A trace without a first token (no call streamed) has none: NULL keeps no row.
    minTtftMs !== null ? ch`ttft_ms >= ${minTtftMs}` : undefined,
    ...Object.entries(filter.properties ?? {}).map(([name, values]) => propertyIn(name, values)),
    ...cleanValues(filter.withoutProperties).map(
      (name) => ch`NOT mapContains(properties, ${name})`,
    ),
    ...[...new Set(filter.without ?? [])].map((field) =>
      field === "user"
        ? raw("end_user_id IS NULL")
        : field === "session"
          ? raw("session_id IS NULL")
          : ch`trace_id NOT IN (SELECT trace_id FROM trace_tasks FINAL
              WHERE project_id = ${projectId} AND notEmpty(tasks))`,
    ),
    ...(filter.and ?? []).map(
      (clause) => traceFilterCondition(projectId, clause, commitTraces) ?? undefined,
    ),
  ];
  return and(...parts) ?? null;
}

/** The trace is one of the traces of these commits (none when no trace has one of them). */
function inCommits(
  shas: readonly string[] | undefined,
  commitTraces: CommitTraces,
): ChSql | undefined {
  const list = cleanValues(shas);
  if (list.length === 0) return undefined;
  const traceIds = [...new Set(list.flatMap((sha) => commitTraces.get(sha) ?? []))];
  return ch`has(${param(traceIds, "Array(String)")}, trace_id)`;
}

/** Every commit sha of a filter and of its clauses. */
export function filterCommits(filter: TraceFilter | undefined): string[] {
  if (!filter) return [];
  return [
    ...new Set([
      ...cleanValues(filter.commits),
      ...(filter.and ?? []).flatMap((clause) => filterCommits(clause)),
    ]),
  ];
}

function inTasks(projectId: string, tasks: readonly string[] | undefined): ChSql | undefined {
  const list = cleanValues(tasks);
  if (list.length === 0) return undefined;
  return ch`trace_id IN (SELECT trace_id FROM trace_tasks FINAL
    WHERE project_id = ${projectId} AND hasAny(tasks, ${list}))`;
}

function propertyIn(name: string, values: readonly string[]): ChSql | undefined {
  const list = cleanValues(values);
  if (list.length === 0) return undefined;
  return or(
    ...list.map((value) => ch`properties[${name}] = ${value} AND mapContains(properties, ${name})`),
  );
}

function anyOf(column: string, values: readonly string[] | undefined): ChSql | undefined {
  const list = cleanValues(values);
  return list.length > 0 ? ch`hasAny(${raw(column)}, ${list})` : undefined;
}

function oneOf(column: string, values: readonly string[] | undefined): ChSql | undefined {
  const list = cleanValues(values);
  return list.length > 0 ? ch`${raw(column)} IN ${list}` : undefined;
}

function cleanValues(values: readonly string[] | undefined): string[] {
  return [...new Set((values ?? []).map((value) => value.trim()).filter(Boolean))];
}

function atLeast(value: number | undefined): number | null {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : null;
}
