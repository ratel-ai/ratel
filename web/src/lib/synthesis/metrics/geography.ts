import type { GeographyQuery } from "@/lib/contracts/query";
import { addressResolution } from "@/lib/ingest/geo/address";
import { ch, raw } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { QueryScope } from "@/lib/synthesis/metrics/catalog";
import { countLocatedCh } from "@/lib/synthesis/metrics/clickhouse";
import { measureBy } from "@/lib/synthesis/metrics/query";
import { withClause } from "@/lib/synthesis/traces/trace-filter-clauses";
import type { TraceFilter } from "@/lib/synthesis/traces/trace-filters";

/** A measure by country, or by region of one country. */

export interface GeographyPlace {
  /** "US", or "US-CA". */
  code: string;
  value: number | null;
  /** Traces, or scorer results, behind the value. */
  samples: number;
}

export interface GeographyResult {
  kind: "geography";
  /** The highest value first. */
  places: GeographyPlace[];
  /** How many of the matching traces have a place to be shown at. */
  located: { traces: number; matched: number };
  /** Whether the deployment resolves IP addresses. */
  resolvesAddresses: boolean;
}

/** More than there are countries, or regions of one. */
const PLACE_LIMIT = 400;

export async function runGeography(
  projectId: string,
  { measures, filters, country }: GeographyQuery,
  scope: QueryScope,
  resolves: () => Promise<boolean> = addressResolution,
): Promise<GeographyResult> {
  const places = await measureBy(
    projectId,
    { measures, filters },
    {
      group: { column: raw(country ? "geo_region" : "geo_country"), array: false },
      where: country ? ch`geo_country = ${country}` : raw("geo_country IS NOT NULL"),
      limit: PLACE_LIMIT,
    },
    scope,
  );
  const { scorer: _, ...own } = filters;
  const filter = withClause<TraceFilter>(own, scope.filter);
  const count = await countLocatedCh(
    await telemetryReadClient(),
    projectId,
    filter,
    scope,
    country,
  );
  return {
    kind: "geography",
    places: places.map(({ group, value, samples }) => ({ code: group, value, samples })),
    located: { traces: Number(count?.located ?? 0), matched: Number(count?.matched ?? 0) },
    resolvesAddresses: await resolves(),
  };
}
