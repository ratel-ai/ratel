import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { getDb } from "@/lib/platform/db/client";
import { listPropertyFacetRows } from "@/lib/synthesis/traces/clickhouse/readers";
import type { TraceFacetValue } from "@/lib/synthesis/traces/queries";
import { TRACE_FILTER_FACET_LIMIT } from "@/lib/synthesis/traces/trace-filters";

/**
 * The values a filter of a trace property offers (RTL-396): for each name asked, its most frequent
 * values on the project's trace summaries in the window, `TRACE_FILTER_FACET_LIMIT` (50) at most.
 * One bounded query for every name on the ClickHouse `traces` table, as the facets of the other
 * filters are.
 */

export type PropertyFacetsDb = Pick<ReturnType<typeof getDb>, "execute">;

/** Each name with its values, most traces first; a name with no value in the window has none. */
export async function getPropertyFacets(
  projectId: string,
  names: readonly string[],
  window: { since: Date; until?: Date },
  _db: PropertyFacetsDb,
  limit = TRACE_FILTER_FACET_LIMIT,
): Promise<Record<string, TraceFacetValue[]>> {
  const facets: Record<string, TraceFacetValue[]> = Object.fromEntries(
    names.map((name) => [name, []]),
  );
  if (names.length === 0) return facets;
  const rows = await listPropertyFacetRows(
    await telemetryReadClient(),
    projectId,
    names,
    window,
    limit,
  );
  for (const row of rows) facets[row.name]?.push({ value: row.value, count: Number(row.count) });
  return facets;
}
