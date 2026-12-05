import type { ArmSearchSpan } from "./types";

/**
 * An arm's capability searches, per search (RP-1799): the hits the agent got back apart from the
 * hits the inner search found. A search reports its inner count (`ratel.search.hit_count`, all
 * the candidates it scored) while the agent reads only the ranked hits it returned, so "45 hits"
 * is not padding when the agent got 3.
 */
export interface ArmSearchHits {
  searches: number;
  /** Average ranked hits returned to the agent; null when no search of the arm stored its hits. */
  returnedHits: number | null;
  /** Average `ratel.search.hit_count`; null when no search of the arm reported one. */
  innerSearchHits: number | null;
}

/** Each arm's {@link ArmSearchHits}, keyed by arm; an arm with no search is absent. */
export function armSearchHits(spans: readonly ArmSearchSpan[]): Map<string, ArmSearchHits> {
  const byArm = new Map<string, ArmSearchSpan[]>();
  for (const span of spans) byArm.set(span.arm, [...(byArm.get(span.arm) ?? []), span]);
  const result = new Map<string, ArmSearchHits>();
  for (const [arm, searches] of byArm) {
    const stored = searches.some((search) => search.hits.length > 0);
    const reported = searches.flatMap((search) =>
      search.reportedHitCount === null ? [] : [search.reportedHitCount],
    );
    result.set(arm, {
      searches: searches.length,
      returnedHits: stored ? average(searches.map((search) => search.hits.length)) : null,
      innerSearchHits: reported.length > 0 ? average(reported) : null,
    });
  }
  return result;
}

function average(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}
