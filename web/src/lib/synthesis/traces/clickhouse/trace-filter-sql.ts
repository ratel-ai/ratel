import { and, type ChSql, ch, or, raw } from "@/lib/platform/clickhouse/read-sql";
import type { TraceFilter } from "../trace-filters";

/**
 * `traceFilterCondition` (`../trace-filters.ts`) on the ClickHouse `traces` table, read by bare
 * column names. A task filter reads `trace_tasks`, which holds each trace's tasks as the Postgres
 * task filter finds them (the turn ledger), so no read goes back to Postgres. Values of one
 * property are alternatives (OR); properties combine (AND). Null when it filters nothing.
 */
export function traceFilterCondition(
  projectId: string,
  filter: TraceFilter | undefined,
): ChSql | null {
  if (!filter) return null;
  const minCostUsd = atLeast(filter.minCostUsd);
  const minTokens = atLeast(filter.minTokens);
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
    filter.status === "failed"
      ? raw("has_error")
      : filter.status === "ok"
        ? raw("NOT has_error")
        : undefined,
    minCostUsd !== null ? ch`cost_usd >= ${minCostUsd}` : undefined,
    minTokens !== null ? ch`input_tokens + output_tokens >= ${minTokens}` : undefined,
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
    ...(filter.and ?? []).map((clause) => traceFilterCondition(projectId, clause) ?? undefined),
  ];
  return and(...parts) ?? null;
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
