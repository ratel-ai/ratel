/**
 * The filter of the page an RQL query runs under (a dashboard, Explore): the trace filter of the
 * console, in its own words here, so the domain stays pure. A row is kept when its trace matches,
 * as the metric form keeps it. Each clause of `and` must match too.
 */
export interface RqlPageFilter {
  models?: readonly string[];
  tools?: readonly string[];
  services?: readonly string[];
  environments?: readonly string[];
  agents?: readonly string[];
  mcpServers?: readonly string[];
  /** End users: the trace's `user_id`. */
  users?: readonly string[];
  /** Sessions: the trace's `session_id`. */
  sessions?: readonly string[];
  /** "failed": the run failed by the one failed-run rule (`run_failed`); "ok": it did not. */
  status?: "failed" | "ok";
  minCostUsd?: number;
  minTokens?: number;
  /** Trace properties (ADR-0012): of one name, any of its values; names combine. */
  properties?: Readonly<Record<string, readonly string[]>>;
  /** Trace properties the trace has no value of. */
  withoutProperties?: readonly string[];
  and?: readonly RqlPageFilter[];
}

/** The SQL of the two parts of a page filter that differ between the engines. */
export interface PageFilterSyntax {
  /** The list column holds the value. */
  listHas(column: string, value: string): string;
  /** The text of one trace property, null when the trace has none. `name` is a bound value. */
  property(name: string): string;
}

/** Postgres: a list is an array, the properties are JSON. */
export const POSTGRES_FILTER_SYNTAX: PageFilterSyntax = {
  listHas: (column, value) => `${value} = any("${column}")`,
  property: (name) => `("properties" ->> ${name})`,
};

/** The parts of a filter as conditions on the columns of `rql.traces`; empty when it keeps all. */
export function pageFilterConditions(
  filter: RqlPageFilter,
  param: (value: string | number) => string,
  syntax: PageFilterSyntax = POSTGRES_FILTER_SYNTAX,
): string[] {
  const parts: string[] = [];
  const anyOf = (column: string, values: readonly string[] | undefined) => {
    const kept = cleaned(values);
    if (kept.length > 0)
      parts.push(`(${kept.map((value) => syntax.listHas(column, param(value))).join(" or ")})`);
  };
  const oneOf = (column: string, values: readonly string[] | undefined) => {
    const kept = cleaned(values);
    if (kept.length > 0) parts.push(`"${column}" in (${kept.map(param).join(", ")})`);
  };
  anyOf("models", filter.models);
  anyOf("tools", filter.tools);
  oneOf("service_name", filter.services);
  oneOf("environment", filter.environments);
  anyOf("agents", filter.agents);
  anyOf("mcp_servers", filter.mcpServers);
  oneOf("user_id", filter.users);
  oneOf("session_id", filter.sessions);
  // The one failed-run rule (FCI-40), as the console's Failed filter reads it.
  if (filter.status === "failed") parts.push(`"run_failed"`);
  if (filter.status === "ok") parts.push(`not "run_failed"`);
  const minCostUsd = positive(filter.minCostUsd);
  if (minCostUsd !== null) parts.push(`"cost_usd" >= ${param(minCostUsd)}`);
  const minTokens = positive(filter.minTokens);
  if (minTokens !== null) parts.push(`"input_tokens" + "output_tokens" >= ${param(minTokens)}`);
  for (const [name, values] of Object.entries(filter.properties ?? {})) {
    const kept = cleaned(values);
    // The name is a bound value, as in properties['name'].
    if (kept.length > 0)
      parts.push(`${syntax.property(param(name))} in (${kept.map(param).join(", ")})`);
  }
  for (const name of cleaned(filter.withoutProperties))
    parts.push(`${syntax.property(param(name))} is null`);
  for (const clause of filter.and ?? []) parts.push(...pageFilterConditions(clause, param, syntax));
  return parts;
}

/** The list columns of `rql.traces` that a page filter names, by the key of the filter. */
const LIST_FILTERS = {
  models: "models",
  tools: "tools",
  agents: "agents",
  mcp_servers: "mcpServers",
} as const satisfies Record<string, keyof RqlPageFilter>;

/**
 * The values each clause of the filter keeps of one list column: one list per clause that names
 * it. A value of `each(list)` must be in each of them, as the metric form groups a filtered list.
 */
export function pageFilterListValues(filter: RqlPageFilter, column: string): string[][] {
  if (!Object.hasOwn(LIST_FILTERS, column)) return [];
  const key = LIST_FILTERS[column as keyof typeof LIST_FILTERS];
  const own = cleaned(filter[key] as readonly string[] | undefined);
  return [
    ...(own.length > 0 ? [own] : []),
    ...(filter.and ?? []).flatMap((clause) => pageFilterListValues(clause, column)),
  ];
}

/** Trimmed, without blanks and repeats: as the console's trace filter reads its values. */
function cleaned(values: readonly string[] | undefined): string[] {
  return [...new Set((values ?? []).map((value) => value.trim()).filter(Boolean))];
}

function positive(value: number | undefined): number | null {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : null;
}
