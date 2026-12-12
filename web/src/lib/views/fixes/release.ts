import { releaseVersionOf } from "@/lib/views/repositories/links/release-tags";

/**
 * Fixes by release (RAT-2221): the fixes found after, or before, a release first showed in the
 * traces. The URL keeps `?release=during:<release>` (or `before:`, `after:`), with the release's full value;
 * the page shows a plain release list (`0.6.2+mac.3.12.0` → `3.12.0`) and, once one is picked, a
 * Before · During · After switch (During by default: found from that release until the next one). Found is the fix's `foundAt`: a
 * fix with no known time, or a release the project does not have, is left to the other filters.
 * Pure and client-safe.
 */

export type ReleaseSide = "before" | "during" | "after";

export interface ReleaseFilter {
  side: ReleaseSide;
  /** The release's full value, as the traces send it. */
  release: string;
}

/** What the filter needs of a release (`Release` of the repositories module). */
export interface ReleaseMark {
  release: string;
  /** ISO time the release first showed in the traces. */
  firstSeenAt: string;
}

const SIDES: readonly ReleaseSide[] = ["before", "during", "after"];

export function parseReleaseFilter(raw: string | null | undefined): ReleaseFilter | null {
  if (!raw) return null;
  const colon = raw.indexOf(":");
  if (colon < 0) return null;
  const side = raw.slice(0, colon);
  const release = raw.slice(colon + 1);
  if (!release || !SIDES.includes(side as ReleaseSide)) return null;
  return { side: side as ReleaseSide, release };
}

export function releaseFilterParam(filter: ReleaseFilter | null): string | null {
  return filter ? `${filter.side}:${filter.release}` : null;
}

/** The release list after "All releases": each release once, newest first, by its short version. */
export function releaseOptions(
  releases: readonly ReleaseMark[],
): { value: string; label: string }[] {
  return [...releases]
    .reverse()
    .map(({ release }) => ({ value: release, label: releaseVersionOf(release) ?? release }));
}

/** The URL value after picking a release (null: all releases); a new pick keeps the side, else During. */
export function pickRelease(current: string | null, release: string | null): string | null {
  if (!release) return null;
  const side = parseReleaseFilter(current)?.side ?? "during";
  return releaseFilterParam({ side, release });
}

/** The URL value after the Before | After switch: the same release on the other side. */
export function pickSide(current: string | null, side: ReleaseSide): string | null {
  const filter = parseReleaseFilter(current);
  return filter ? releaseFilterParam({ ...filter, side }) : null;
}

/** The fixes the URL's release keeps; every fix when it names no release of the project. */
export function filterByRelease<T extends { foundAt: string | null }>(
  fixes: readonly T[],
  raw: string | null | undefined,
  releases: readonly ReleaseMark[],
): T[] {
  const filter = parseReleaseFilter(raw);
  const index = filter ? releases.findIndex((entry) => entry.release === filter.release) : -1;
  const at = index >= 0 ? Date.parse(releases[index].firstSeenAt) : Number.NaN;
  if (!filter || Number.isNaN(at)) return [...fixes];
  // During a release: until the next one first showed (`releases` is oldest first); the newest runs to now.
  const next = releases[index + 1];
  const until = next ? Date.parse(next.firstSeenAt) : Number.POSITIVE_INFINITY;
  return fixes.filter((fix) => {
    const found = fix.foundAt === null ? Number.NaN : Date.parse(fix.foundAt);
    if (Number.isNaN(found)) return false;
    if (filter.side === "before") return found < at;
    if (filter.side === "after") return found >= at;
    return found >= at && found < until;
  });
}
