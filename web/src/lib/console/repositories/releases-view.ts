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

/** Past this many days, the release is only the one in use, not a likely cause. */
const NEAR_DAYS = 7;

/**
 * "Ratel first saw this 1 day after release 3.11.0 (tag v3.11.0-mac). Errors 2% in 3.10.1 → 8% in
 * 3.11.0." An issue's time is when Ratel first saw it, not when it began, so the words never say
 * the release started it; long after a release they only name the release in use.
 */
export function releaseContextText(context: ReleaseContext, issueAt: string): string {
  const days = Math.floor(
    (new Date(issueAt).getTime() - new Date(context.releasedAt).getTime()) / DAY,
  );
  const plural = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;
  const tag = context.ref ? ` (tag ${context.ref})` : "";
  const when =
    days < 1
      ? `Ratel first saw this within a day of release ${context.release}${tag}`
      : days <= NEAR_DAYS
        ? `Ratel first saw this ${plural(days)} after release ${context.release}${tag}`
        : `Ratel first saw this while ${context.release} was the newest release${tag} (${plural(days)} after it shipped)`;
  const errors =
    context.previous && context.previousErrorRate !== null
      ? ` Errors ${percent(context.previousErrorRate)} in ${context.previous} → ${percent(context.errorRate)} in ${context.release}.`
      : "";
  return `${when}.${errors}`;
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
    cost: `$${release.avgCostUsd.toFixed(4)} per trace`,
    commit: release.commit ? (release.commit.ref ?? release.commit.sha.slice(0, 7)) : null,
  };
}
