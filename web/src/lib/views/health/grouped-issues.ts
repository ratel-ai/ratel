import {
  type ProblemGroup as IssueGroup,
  PROBLEM_GROUP_LABELS,
  PROBLEM_GROUPS,
} from "@/lib/readings/trace-problems/groups";
import { type OutcomePillar, PILLAR_LABEL } from "@/lib/readings/trace-signals/health-pillars";
import type { HealthScoreView } from "@/lib/readings/trace-signals/health-score";
import type { CategoryRate } from "@/lib/views/health/issue-categories";
import type { IssueRow } from "@/lib/views/health/issue-rows";
import type { IssueFixLink } from "@/lib/views/health/session-issues/fix-links";
import {
  type OneIssueListModel,
  type OneListPareto,
  paretoOfCalls,
} from "@/lib/views/health/session-issues/one-list";
import type { IssueRow as SessionIssueRow } from "@/lib/views/health/session-issues/page-model";
import { oneListGroup } from "@/lib/views/health/session-issues/signal-rows";

/**
 * Agent health's Issues in the layout it has today, under Ratel's own groups (`healthOneIssueList`):
 * Errors, Outages, Latency, Cost, Agent confusion, Repeated work, Tool related. The rows are the
 * ones the page lists today, one per kind, chains folded under their task. A session issue joins
 * them only when it has a proven fix and no row already tells it, so the list stays short. One
 * sentence above it says which few issues cause most of the failed calls. Pure.
 */

/** A session issue with a proven fix, listed under its group. */
export interface SessionFixRow {
  id: string;
  issue: SessionIssueRow;
  /** The calls it wastes; null when they are counted under another issue. */
  calls: number | null;
  fix: IssueFixLink;
}

/** One group of the Issues section. */
export interface GroupCategory {
  level: IssueGroup;
  label: string;
  /** Points its rows would win back; null without a score. */
  lost: number | null;
  rates: readonly CategoryRate[];
  rows: readonly IssueRow[];
  sessionRows: readonly SessionFixRow[];
  issues: number;
  early: number;
  healthy: boolean;
}

export interface GroupedIssues {
  categories: readonly GroupCategory[];
  /** Over the failed calls the rows count; with none, over the Health score points they cost. */
  pareto: OneListPareto;
  unit: "calls" | "points";
  /** "2 issues cause 83% of the failed calls. Fix them first."; null with nothing to rank. */
  sentence: string | null;
}

/**
 * The Pareto as one short sentence, in the page's words: which few issues cause most of the
 * failed calls or, where none counts calls, most of the points the Health score loses. It names
 * the few, never a total, so it cannot disagree with the count above the list. Pure.
 */
export function groupedParetoSentence(
  pareto: OneListPareto,
  unit: "calls" | "points",
): string | null {
  const few = pareto.fixFirst.size;
  if (few === 0) return null;
  const what = unit === "calls" ? "the failed calls" : "the points your Health score loses";
  const subject = few === 1 ? "1 issue causes" : `${few} issues cause`;
  const them = few === 1 ? "it" : "them";
  const part = pareto.share >= 0.995 ? "all" : `${Math.round(pareto.share * 100)}% of`;
  return `${subject} ${part} ${what}. Fix ${them} first.`;
}

/** Each measured rate under the group it speaks for. */
const PILLAR_GROUP: Readonly<Record<OutcomePillar, IssueGroup>> = {
  ended: "errors",
  tasks: "errors",
  calls: "errors",
  corrections: "confusion",
  top_5: "tools",
};

/** The calls a row counts: the sum of its members' (Agent health's own count); null when none counts calls. */
function rowCalls(row: IssueRow, callsBySignal: ReadonlyMap<string, number | null>): number | null {
  let total: number | null = null;
  for (const id of row.memberIds) {
    const calls = callsBySignal.get(id);
    if (calls !== undefined && calls !== null && calls > 0) total = (total ?? 0) + calls;
  }
  return total;
}

export function groupedIssues(
  rows: readonly IssueRow[],
  score: Pick<HealthScoreView, "pillars"> | null,
  list: Pick<OneIssueListModel, "page" | "health" | "fixLinks"> | null,
): GroupedIssues {
  const callsBySignal = new Map<string, number | null>(
    (list?.health?.rows ?? []).map((row) => [row.signalId, row.calls ?? null]),
  );
  // Today's rows, each under the group its kind belongs to; a kind with none (on Intents, not an issue) stays out.
  const placed = rows.flatMap((row) => {
    const group = oneListGroup(row.kind);
    return group ? [{ row, group }] : [];
  });
  const listedSignals = new Map<string, IssueRow>();
  for (const { row } of placed) for (const id of row.memberIds) listedSignals.set(id, row);

  // A session issue joins only with a proven fix, and only when no listed row with a fix tells it.
  const sessionRows: { group: IssueGroup; one: SessionFixRow }[] = [];
  if (list && list.page.state === "ready" && list.fixLinks) {
    for (const issue of list.page.list.rows) {
      const fix = list.fixLinks[issue.id];
      if (!fix) continue;
      const told = (list.health?.matched[issue.id] ?? []).some(
        (match) => (listedSignals.get(match.signalId)?.fixes.length ?? 0) > 0,
      );
      if (told) continue;
      const calls = issue.waste?.wastedCalls ?? null;
      sessionRows.push({
        group: issue.group,
        one: { id: issue.id, issue, calls: calls !== null && calls > 0 ? calls : null, fix },
      });
    }
  }

  const byCalls = paretoOfCalls([
    ...placed.map(({ row }) => ({ id: row.key, calls: rowCalls(row, callsBySignal) })),
    ...sessionRows.map(({ one }) => ({ id: one.id, calls: one.calls })),
  ]);
  // No row counts failed calls: rank by the points each costs, the page's own measure.
  const unit = byCalls.counted > 0 ? "calls" : "points";
  const pareto =
    unit === "calls"
      ? byCalls
      : paretoOfCalls(placed.map(({ row }) => ({ id: row.key, calls: row.points ?? null })));

  const categories = PROBLEM_GROUPS.map((level): GroupCategory => {
    const own = placed.filter((one) => one.group === level).map((one) => one.row);
    const sessions = sessionRows.filter((one) => one.group === level).map((one) => one.one);
    const early = own.filter((row) => row.tone === "early").length;
    const pointed = own.filter((row) => row.points !== undefined);
    const lost = score
      ? Math.round(pointed.reduce((sum, row) => sum + (row.points ?? 0), 0))
      : null;
    return {
      level,
      label: PROBLEM_GROUP_LABELS[level],
      lost,
      rates: (score?.pillars ?? [])
        .filter(({ pillar }) => PILLAR_GROUP[pillar] === level)
        .map(({ pillar, good, n }) => ({ pillar, label: PILLAR_LABEL[pillar], good, n })),
      rows: own,
      sessionRows: sessions,
      issues: own.length - early + sessions.length,
      early,
      healthy: own.length === 0 && sessions.length === 0,
    };
  })
    // Only the groups with something to show: the list never fills with empty headings.
    .filter((category) => !category.healthy)
    .sort((a, b) => (b.lost ?? 0) - (a.lost ?? 0) || b.issues - a.issues);

  return { categories, pareto, unit, sentence: groupedParetoSentence(pareto, unit) };
}
