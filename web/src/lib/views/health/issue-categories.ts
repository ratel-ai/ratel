import {
  type OutcomePillar,
  PILLAR_LABEL,
  PILLAR_LEVEL,
} from "@/lib/readings/trace-signals/health-pillars";
import {
  HARM_LABEL,
  HARM_LEVELS,
  type HealthScoreView,
  ISSUE_HARM,
  type IssueHarm,
} from "@/lib/readings/trace-signals/health-score";
import type { IssueRow } from "@/lib/views/health/issue-rows";

/** A measured rate as its category shows it. */
export interface CategoryRate {
  pillar: OutcomePillar;
  label: string;
  /** Share of good outcomes, in [0, 1]. */
  good: number;
  /** Observations behind it. */
  n: number;
}

/** One level of the Health score: what it costs, and why. */
export interface IssueCategory {
  level: IssueHarm;
  label: string;
  /** Whole points the level costs; null when the page shows no score. */
  lost: number | null;
  rates: readonly CategoryRate[];
  /** The issues in the order given (most points first), the ones too early to call after them. */
  rows: readonly IssueRow[];
  /** Rows that count as issues. */
  issues: number;
  /** Rows still too early to call. */
  early: number;
  /** Nothing listed and nothing lost. */
  healthy: boolean;
}

/**
 * The issues and the measured rates under the four levels the Health score counts by, worst
 * first. With a score, the lost points are the score's own, so they add up to `100 − value`.
 */
export function issueCategories(
  rows: readonly IssueRow[],
  score: Pick<HealthScoreView, "lost" | "pillars"> | null,
): IssueCategory[] {
  return HARM_LEVELS.map((level) => {
    const own = rows.filter((row) => ISSUE_HARM[row.kind] === level);
    const early = own.filter((row) => row.tone === "early").length;
    const lost = score ? score.lost[level] : null;
    return {
      level,
      label: HARM_LABEL[level],
      lost,
      rates: (score?.pillars ?? [])
        .filter(({ pillar }) => PILLAR_LEVEL[pillar] === level)
        .map(({ pillar, good, n }) => ({ pillar, label: PILLAR_LABEL[pillar], good, n })),
      rows: own,
      issues: own.length - early,
      early,
      healthy: own.length === 0 && !lost,
    };
  });
}

/**
 * `consoleRevamp` (Gian): the categories with issues first, most points lost first, so what
 * needs attention leads; the empty ones after them, in the levels' order. Stable.
 */
export function orderedCategories<C extends Pick<IssueCategory, "level" | "issues" | "lost">>(
  categories: readonly C[],
): C[] {
  const withIssues = categories.filter((category) => category.issues > 0);
  const empty = categories.filter((category) => category.issues === 0);
  return [...[...withIssues].sort((a, b) => (b.lost ?? 0) - (a.lost ?? 0)), ...empty];
}

/**
 * The fix "Review the top fix" opens: the first open fix of the issue worth the most points.
 * A too-early issue, an issue with no fix and an applied fix are passed over; without points
 * the first listed row wins, as rows come worst first. Null when no issue has an open fix.
 */
export function topFix(
  rows: readonly Pick<IssueRow, "points" | "tone" | "fixes">[],
): IssueRow["fixes"][number] | null {
  let best: { points: number; fix: IssueRow["fixes"][number] } | null = null;
  for (const row of rows) {
    if (row.tone === "early") continue;
    const fix = row.fixes.find((candidate) => !candidate.applied);
    if (!fix) continue;
    const points = row.points ?? 0;
    if (!best || points > best.points) best = { points, fix };
  }
  return best?.fix ?? null;
}
