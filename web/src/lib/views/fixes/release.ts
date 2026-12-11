import { releaseVersionOf } from "@/lib/views/repositories/links/release-tags";

/**
 * Fixes by release (RAT-2221): the fixes found after, or before, a release first showed in the
 * traces. The URL keeps `?release=after:<release>` (or `before:`), with the release's full value;
 * the select shows its version (`0.6.2+mac.3.12.0` → `3.12.0`). Found is the fix's `foundAt`: a
 * fix with no known time, or a release the project does not have, is left to the other filters.
 * Pure and client-safe.
 */

export type ReleaseSide = "after" | "before";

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

const SIDES: readonly ReleaseSide[] = ["after", "before"];
const SIDE_WORD: Readonly<Record<ReleaseSide, string>> = { after: "After", before: "Before" };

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

/** The select's options after "All releases": after and before each release, newest first. */
export function releaseOptions(
  releases: readonly ReleaseMark[],
): { value: string; label: string }[] {
  return [...releases].reverse().flatMap(({ release }) => {
    const label = releaseVersionOf(release) ?? release;
    return SIDES.map((side) => ({
      value: releaseFilterParam({ side, release })!,
      label: `${SIDE_WORD[side]} ${label}`,
    }));
  });
}

/** The fixes the URL's release keeps; every fix when it names no release of the project. */
export function filterByRelease<T extends { foundAt: string | null }>(
  fixes: readonly T[],
  raw: string | null | undefined,
  releases: readonly ReleaseMark[],
): T[] {
  const filter = parseReleaseFilter(raw);
  const mark = filter ? releases.find((entry) => entry.release === filter.release) : undefined;
  const at = mark ? Date.parse(mark.firstSeenAt) : Number.NaN;
  if (!filter || Number.isNaN(at)) return [...fixes];
  return fixes.filter((fix) => {
    const found = fix.foundAt === null ? Number.NaN : Date.parse(fix.foundAt);
    if (Number.isNaN(found)) return false;
    return filter.side === "after" ? found >= at : found < at;
  });
}
