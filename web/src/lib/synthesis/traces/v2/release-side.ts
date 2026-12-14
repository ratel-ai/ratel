import type { TraceFilter } from "@/lib/synthesis/traces/trace-filters";

/**
 * The Before · During · After switch of the Traces Release filter (RAT-2231), as Fixes has it
 * (`views/fixes/release.ts`). With one release picked (`prop.release`), `?releaseSide=before|after`
 * widens it to other releases, by when each first showed in the traces:
 *
 * - During (no parameter): the release alone, the plain Release filter.
 * - Before: the releases first seen before it.
 * - After: the release and those first seen after it.
 *
 * The page turns the side into a plain list of releases (`withReleaseSideApplied`), so every reader
 * of a `TraceFilter` (Postgres, ClickHouse, metrics) stays as it is. Pure and client-safe.
 */

export type ReleaseSide = "before" | "during" | "after";

export interface ReleaseSidePick {
  /** The release's full value, as the traces send it. */
  release: string;
  side: ReleaseSide;
}

/** What the switch needs of a release (`ReleaseRow` of the repositories module). */
export interface ReleaseMark {
  release: string;
  /** ISO time the release first showed in the traces. */
  firstSeenAt: string;
}

export const RELEASE_SIDE_PARAM = "releaseSide";
const RELEASE_PARAM = "prop.release";
/**
 * The release list of a side with no release on it (Before the oldest): a value no trace sends,
 * since an empty list would be no filter at all, and show every trace.
 */
export const NO_RELEASE = "ratel:no-release";
/** Never survive a filter change: the page and the open row belong to the old list. */
const VOLATILE = ["cursor", "peek"] as const;

function parse(search: string): URLSearchParams {
  return new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
}

/** The picked release and its side; null unless exactly one release is picked. */
export function releaseSideOf(search: string): ReleaseSidePick | null {
  const params = parse(search);
  const releases = [
    ...new Set(
      params
        .getAll(RELEASE_PARAM)
        .map((value) => value.trim())
        .filter(Boolean),
    ),
  ];
  if (releases.length !== 1) return null;
  const raw = params.get(RELEASE_SIDE_PARAM);
  const side: ReleaseSide = raw === "before" || raw === "after" ? raw : "during";
  return { release: releases[0], side };
}

/** The query string after the switch: During drops the parameter; the list starts from its first page. */
export function withReleaseSide(search: string, side: ReleaseSide): string {
  const params = parse(search);
  if (side === "during") params.delete(RELEASE_SIDE_PARAM);
  else params.set(RELEASE_SIDE_PARAM, side);
  for (const name of VOLATILE) params.delete(name);
  const text = params.toString();
  return text ? `?${text}` : "";
}

/** The releases a side keeps; the release alone when the project does not list it. */
export function releasesForSide(pick: ReleaseSidePick, releases: readonly ReleaseMark[]): string[] {
  const ordered = [...releases].sort(
    (a, b) => a.firstSeenAt.localeCompare(b.firstSeenAt) || a.release.localeCompare(b.release),
  );
  const index = ordered.findIndex((entry) => entry.release === pick.release);
  if (pick.side === "during" || index < 0) return [pick.release];
  const kept = pick.side === "before" ? ordered.slice(0, index) : ordered.slice(index);
  return kept.length > 0 ? kept.map((entry) => entry.release) : [NO_RELEASE];
}

/** The filter with the side's releases in place of the picked one; the same filter for During. */
export function withReleaseSideApplied(
  filter: TraceFilter,
  search: string,
  releases: readonly ReleaseMark[],
): TraceFilter {
  const pick = releaseSideOf(search);
  if (!pick || pick.side === "during") return filter;
  return {
    ...filter,
    properties: { ...filter.properties, release: releasesForSide(pick, releases) },
  };
}

/** Whether the page must read the project's releases to apply the side. */
export function needsReleases(search: string): boolean {
  const pick = releaseSideOf(search);
  return pick !== null && pick.side !== "during";
}
