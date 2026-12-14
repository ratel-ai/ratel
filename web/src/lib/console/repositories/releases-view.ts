import type { Release, ReleaseContext } from "@/lib/views/repositories/releases/timeline";

/**
 * The words of the release views (RAT-2206): the "Started …" line of an Agent health issue and
 * each row of the Releases table on Settings > Repositories. Pure.
 */

const DAY = 24 * 60 * 60_000;

/** A share as a percent: whole above 1%, one decimal below, "0%" for none. */
export function percent(rate: number): string {
  if (rate === 0) return "0%";
  const value = rate * 100;
  return value < 1 ? `${Math.round(value * 10) / 10}%` : `${Math.round(value)}%`;
}

export type ReleaseContextView = {
  release: string;
  /** The error rate of the release before and of this one; null without a release before. */
  errors: { from: string; to: string; worse: boolean } | null;
  /** The words a tooltip holds: when the release shipped, its tag, the error rates. */
  title: string;
};

/**
 * An Agent health issue's release as one short row (RAT-2206): the release, the error change from
 * the release before, and the rest in a tooltip. An issue's time is when Ratel first saw it, so the
 * words say the release was "in use", never that it started the issue.
 */
export function releaseContextView(context: ReleaseContext, issueAt: string): ReleaseContextView {
  const days = Math.floor(
    (new Date(issueAt).getTime() - new Date(context.releasedAt).getTime()) / DAY,
  );
  const when =
    days < 1 ? "the day it shipped" : `${days} ${days === 1 ? "day" : "days"} after it shipped`;
  const tag = context.ref ? ` (tag ${context.ref})` : "";
  const before = context.previous !== null && context.previousErrorRate !== null;
  const rates = before
    ? ` Errors ${percent(context.previousErrorRate ?? 0)} in ${context.previous}, ${percent(context.errorRate)} in ${context.release}.`
    : "";
  return {
    release: context.release,
    errors: before
      ? {
          from: percent(context.previousErrorRate ?? 0),
          to: percent(context.errorRate),
          worse: context.errorRate > (context.previousErrorRate ?? 0),
        }
      : null,
    title: `In use when Ratel first saw this, ${when}${tag}.${rates}`,
  };
}

export type ReleaseRowView = {
  errorRate: string;
  /** The change of the error rate from the previous release, in percentage points; null for the first. */
  change: { text: string; worse: boolean } | null;
  cost: string;
  /** The tag of its commit, else its short sha; null without a commit. */
  commit: string | null;
};

export function releaseRowView(release: Release): ReleaseRowView {
  const change =
    release.errorRateChange === null
      ? null
      : {
          text: `${release.errorRateChange > 0 ? "+" : release.errorRateChange < 0 ? "−" : "±"}${Math.round(Math.abs(release.errorRateChange) * 100)} pts`,
          worse: release.errorRateChange > 0,
        };
  return {
    errorRate: percent(release.errorRate),
    change,
    cost: `$${release.avgCostUsd.toFixed(4)}`,
    commit: release.commit ? (release.commit.ref ?? release.commit.sha.slice(0, 7)) : null,
  };
}

/** The `shown` newest of releases given oldest first, and how many more there are. */
export function releasesPage<T>(
  oldestFirst: readonly T[],
  shown: number,
): { rows: T[]; more: number } {
  const newestFirst = [...oldestFirst].reverse();
  return { rows: newestFirst.slice(0, shown), more: Math.max(0, newestFirst.length - shown) };
}
