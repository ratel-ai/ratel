/**
 * The releases of a project as its traces show them (RAT-2206): each value of the standard trace
 * property `release` (`service.version`, `app.version`, `release`), when it was first seen, how
 * its traces did, and the commit Ratel found for it. Pure: `store.ts` reads the rows.
 */

/** The commit of a release: the best `trace_commits` row of its traces, with its repository. */
export type ReleaseCommit = {
  sha: string;
  /** The release tag or other ref the commit came from, when there is one. */
  ref: string | null;
  source: string;
  /** `owner/name` of the linked repository. */
  repository: string;
};

export type ReleaseRow = {
  release: string;
  firstSeenAt: string;
  lastSeenAt: string;
  traces: number;
  errors: number;
  costUsd: number;
  commit: ReleaseCommit | null;
};

export type Release = ReleaseRow & {
  /** The release first seen just before this one, or null for the first. */
  previous: string | null;
  /** Share of its traces with an error, 0 to 1. */
  errorRate: number;
  avgCostUsd: number;
  /** The error rate minus the previous release's, or null for the first. */
  errorRateChange: number | null;
  /** The commits between the previous release and this one on GitHub, when both have a commit in the same repository. */
  changesUrl: string | null;
};

const round = (value: number): number => Math.round(value * 10_000) / 10_000;

/** The releases oldest first, each with its previous release, its rates and its changes link. */
export function releaseTimeline(rows: readonly ReleaseRow[]): Release[] {
  const ordered = [...rows].sort(
    (a, b) => a.firstSeenAt.localeCompare(b.firstSeenAt) || a.release.localeCompare(b.release),
  );
  const out: Release[] = [];
  for (const row of ordered) {
    const before = out.at(-1) ?? null;
    const errorRate = row.traces > 0 ? round(row.errors / row.traces) : 0;
    out.push({
      ...row,
      previous: before?.release ?? null,
      errorRate,
      avgCostUsd: row.traces > 0 ? round(row.costUsd / row.traces) : 0,
      errorRateChange: before ? round(errorRate - before.errorRate) : null,
      changesUrl: changesBetween(before?.commit ?? null, row.commit),
    });
  }
  return out;
}

function changesBetween(from: ReleaseCommit | null, to: ReleaseCommit | null): string | null {
  if (!from || !to || from.repository !== to.repository || from.sha === to.sha) return null;
  return compareUrl(to.repository, from.sha, to.sha);
}

/** GitHub's page of the commits between two shas of a repository. */
export function compareUrl(repository: string, fromSha: string, toSha: string): string {
  const path = repository
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");
  return `https://github.com/${path}/compare/${fromSha}...${toSha}`;
}

/** The newest release first seen at or before `at` (an ISO time), or null. */
export function releaseBefore(timeline: readonly Release[], at: string): Release | null {
  let found: Release | null = null;
  for (const release of timeline) {
    if (release.firstSeenAt <= at) found = release;
  }
  return found;
}

/** The Traces list filtered on one release (the `prop.release` filter of the list). */
export function releaseTracesHref(projectId: string, release: string): string {
  const query = new URLSearchParams({ "prop.release": release });
  return `/project/${projectId}/traces?${query.toString()}`;
}

/** What an Agent health issue shows about the release it started with. */
export type ReleaseContext = {
  release: string;
  releasedAt: string;
  previous: string | null;
  /** The release tag or ref of its commit, when Ratel found one. */
  ref: string | null;
  errorRate: number;
  previousErrorRate: number | null;
  changesUrl: string | null;
  tracesHref: string;
};

/** The release an issue first seen at `at` started with, or null when no release came before it. */
export function releaseContextAt(
  projectId: string,
  timeline: readonly Release[],
  at: string,
): ReleaseContext | null {
  const release = releaseBefore(timeline, at);
  if (!release) return null;
  const previous = timeline.find((candidate) => candidate.release === release.previous) ?? null;
  return {
    release: release.release,
    releasedAt: release.firstSeenAt,
    previous: release.previous,
    ref: release.commit?.ref ?? null,
    errorRate: release.errorRate,
    previousErrorRate: previous?.errorRate ?? null,
    changesUrl: release.changesUrl,
    tracesHref: releaseTracesHref(projectId, release.release),
  };
}
