import { problemLabel } from "@/lib/readings/trace-problems/copy";
import {
  type ProblemGroup as IssueGroup,
  PROBLEM_GROUP_LABELS,
  PROBLEM_GROUPS,
} from "@/lib/readings/trace-problems/groups";
import { type OutcomePillar, PILLAR_LABEL } from "@/lib/readings/trace-signals/health-pillars";
import { type HealthScoreView, ISSUE_HARM } from "@/lib/readings/trace-signals/health-score";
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
 * Agent health's Issues in the layout it has today, under Ratel's own groups (`sessionIssues`):
 * Errors, Outages, Latency, Cost, Agent confusion, Repeated work, Tool related, then Tidying. The
 * rows are the ones the page lists today, one per kind, chains folded under their task. What the
 * Health score calls tidying (chains, steps that always run in order, tools nobody uses) is not a
 * failure: it goes last, closed, and never into the sentence. A session issue joins the rows only
 * when it has a proven fix and no row already tells it, so the list stays short. One sentence
 * above names the few issues that cause most of the failed calls. Pure.
 */

/** Ratel's groups, and Tidying last: what could be simpler, where nothing fails. */
export type ShownGroup = IssueGroup | "tidying";

export const TIDYING_LABEL = "Tidying";

/** A session issue with a proven fix, listed under its group. */
export interface SessionFixRow {
  id: string;
  issue: SessionIssueRow;
  /** What it is called, with the tool it is about: "Never works · send_to_owner". */
  title: string;
  /** The calls it wastes; null when they are counted under another issue. */
  calls: number | null;
  fix: IssueFixLink;
}

/** One group of the Issues section. */
export interface GroupCategory {
  level: ShownGroup;
  label: string;
  /** Points its rows would win back; null without a score. */
  lost: number | null;
  rates: readonly CategoryRate[];
  rows: readonly IssueRow[];
  sessionRows: readonly SessionFixRow[];
  issues: number;
  early: number;
  healthy: boolean;
  /** Tidying: listed last and closed, whatever it costs. */
  quiet: boolean;
}

export interface GroupedIssues {
  categories: readonly GroupCategory[];
  /** Over the failed calls of the failure rows only: no chain, wait or cost ever comes first. */
  pareto: OneListPareto;
  /** The rows to fix first, by the key the list draws them with, in rank order. */
  fixFirst: readonly string[];
  /**
   * Of {@link fixFirst}, the rows with a fix of their own: they say "Fix first". The rest have
   * nothing to apply yet, so they say "Prioritize".
   */
  withFix: readonly string[];
  /**
   * By row id, what its "Fix first" or "Prioritize" badge says on hover: the Pareto, this row's
   * part of the failed calls, and what to do next.
   */
  notes: Readonly<Record<string, string>>;
  /**
   * "2 issues cause 85% of the failed calls: A, and B. Fix them first." ("Prioritize them." when
   * one of them has no fix of its own); null when nothing failed.
   */
  sentence: string | null;
  /**
   * The same as a short callout: "Fix these 2 issues first" ("Prioritize these 2 issues" when one
   * of them has no fix of its own) over "They cause all the failed calls: Retries after errors and
   * Tries what it may not do."; null when nothing failed.
   */
  lead: ParetoLead | null;
}

export interface ParetoLead {
  title: string;
  detail: string;
}

/** Most names the sentence spells out; the rest are counted. */
const NAMED = 3;

/**
 * Whether every one of the few has a fix of its own: only then does the list say "fix first".
 * Without `withFix`, every one is taken to have one.
 */
function allFixable(few: readonly string[], withFix?: ReadonlySet<string>): boolean {
  return withFix === undefined || few.every((id) => withFix.has(id));
}

/**
 * The Pareto as one sentence that names the issues to fix first: which few cause most of the
 * failed calls. With no failed call it says nothing: a list of chains or waits has no "fix first".
 * When one of them has no fix of its own (`withFix`), it says to prioritize them instead. Pure.
 */
export function groupedParetoSentence(
  pareto: OneListPareto,
  titles: ReadonlyMap<string, string> = new Map(),
  withFix?: ReadonlySet<string>,
): string | null {
  const few = [...pareto.fixFirst.entries()].sort((a, b) => a[1] - b[1]).map(([id]) => id);
  if (few.length === 0) return null;
  const subject = few.length === 1 ? "1 issue causes" : `${few.length} issues cause`;
  const them = few.length === 1 ? "it" : "them";
  const part = pareto.share >= 0.995 ? "all" : `${Math.round(pareto.share * 100)}% of`;
  const names = few.slice(0, NAMED).map((id) => titles.get(id) ?? null);
  const named = names.every((name): name is string => name !== null)
    ? `: ${listed(names, few.length - names.length)}`
    : "";
  const next = allFixable(few, withFix) ? `Fix ${them} first.` : `Prioritize ${them}.`;
  return `${subject} ${part} the failed calls${named}. ${next}`;
}

/**
 * The Pareto as a callout's title and line: what to do in a few words, then what the issues cause,
 * named by their kind alone ("Retries after errors"), or by their whole titles when two kinds
 * would read the same. "Fix … first" only when each has a fix of its own (`withFix`), else
 * "Prioritize …". Pure.
 */
export function groupedParetoLead(
  pareto: OneListPareto,
  titles: ReadonlyMap<string, string> = new Map(),
  withFix?: ReadonlySet<string>,
): ParetoLead | null {
  const few = [...pareto.fixFirst.entries()].sort((a, b) => a[1] - b[1]).map(([id]) => id);
  if (few.length === 0) return null;
  const one = few.length === 1;
  const fixable = allFixable(few, withFix);
  const part = pareto.share >= 0.995 ? "all" : `${Math.round(pareto.share * 100)}% of`;
  const full = few.slice(0, NAMED).map((id) => titles.get(id) ?? null);
  const short = full.map((title) => (title ? (title.split(" · ")[0] ?? title) : null));
  const names = new Set(short).size === short.length ? short : full;
  const named = names.every((name): name is string => name !== null)
    ? `: ${listed(names, few.length - names.length)}`
    : "";
  const title = fixable
    ? one
      ? "Fix this issue first"
      : `Fix these ${few.length} issues first`
    : one
      ? "Prioritize this issue"
      : `Prioritize these ${few.length} issues`;
  return {
    title,
    detail: `${one ? "It causes" : "They cause"} ${part} the failed calls${named}.`,
  };
}

/** A share of the failed calls as words: "all" from 99.5%, else "61%". */
function partOf(share: number): string {
  return share >= 0.995 ? "all" : `${Math.round(share * 100)}%`;
}

/**
 * What a marked row's badge says on hover: how many issues cause how much of the failed calls,
 * this row's own part, and the next step: its fix, or its turns when it has no fix of its own.
 * "2 issues cause 85% of the failed calls; this one causes 61% of them. It has no fix yet: start
 * from its turns." Null for a row the Pareto does not mark. Pure.
 */
export function firstNote(pareto: OneListPareto, id: string, withFix: boolean): string | null {
  if (!pareto.fixFirst.has(id)) return null;
  const few = pareto.fixFirst.size;
  const own = pareto.shares.get(id) ?? 0;
  const next = withFix ? "Open its fix." : "It has no fix yet: start from its turns.";
  if (few === 1) {
    const part = partOf(own);
    return `This issue causes ${part === "all" ? "all" : `${part} of`} the failed calls. ${next}`;
  }
  const whole = partOf(pareto.share);
  const ownPart = partOf(own);
  return `${few} issues cause ${whole === "all" ? "all" : `${whole} of`} the failed calls; this one causes ${ownPart === "all" ? "all" : ownPart} of them. ${next}`;
}

/** "A", "A and B", "A, B and C", "A, B, C and 2 more". */
function listed(names: readonly string[], more: number): string {
  const all = more > 0 ? [...names, `${more} more`] : [...names];
  if (all.length <= 1) return all.join("");
  return `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`;
}

/** The session issue groups whose calls failed: what the sentence counts from session issues. */
const FAILURE_GROUPS: ReadonlySet<IssueGroup> = new Set(["errors", "outages"]);

/**
 * The title the grouped list shows: the tools it is about named after it, and a folded chain
 * named by its first and last step ("3 chains from search to wait_for_run"). Pure.
 */
export function shownTitle(row: Pick<IssueRow, "title" | "tools">): string {
  const chains = /^(\d+) chains inside (.+)$/.exec(row.title);
  if (chains) {
    const steps = chains[2]!.split(" > ");
    return steps.length >= 3
      ? `${chains[1]} chains from ${steps[0]} to ${steps.at(-1)}`
      : row.title;
  }
  const names = row.tools.shown.map((member) => {
    const tools = member.map(shortTool);
    return tools.length <= 2 ? tools.join(" + ") : `${tools[0]} to ${tools.at(-1)}`;
  });
  if (names.length === 0) return row.tools.count ? `${row.title} · ${row.tools.count}` : row.title;
  if (names.some((name) => row.title.includes(name))) return row.title;
  const more = row.tools.more > 0 ? ` and ${row.tools.more} more` : "";
  return `${row.title} · ${names.join(", ")}${more}`;
}

/** A tool's own name, without its MCP server: `task_update` for `mcp__board__task_update`. */
const shortTool = (toolId: string): string => toolId.replace(/^mcp__.+?__/, "");

/** A session issue's name and the tool it is about. */
export function sessionTitle(issue: SessionIssueRow): string {
  const label = problemLabel(issue);
  const tool = issue.toolIds[0];
  return tool ? `${label} · ${shortTool(tool)}` : label;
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
  // Today's rows, each under the group its kind belongs to; a kind with none (on Intents, not an issue)
  // stays out. What the Health score calls tidying goes under Tidying, as it does there.
  const placed = rows.flatMap((row): { row: IssueRow; group: ShownGroup }[] => {
    const group = oneListGroup(row.kind);
    if (!group) return [];
    const shown = { ...row, title: shownTitle(row) };
    return [{ row: shown, group: ISSUE_HARM[row.kind] === "tidies" ? "tidying" : group }];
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
        one: {
          id: issue.id,
          issue,
          title: sessionTitle(issue),
          calls: calls !== null && calls > 0 ? calls : null,
          fix,
        },
      });
    }
  }

  // Only what failed is ranked: the rows whose turns fail, and the session issues of failed calls.
  const pareto = paretoOfCalls([
    ...placed
      .filter(({ row }) => ISSUE_HARM[row.kind] === "breaks")
      .map(({ row }) => ({ id: row.key, calls: rowCalls(row, callsBySignal) })),
    ...sessionRows
      .filter(({ group }) => FAILURE_GROUPS.has(group))
      .map(({ one }) => ({ id: one.id, calls: one.calls })),
  ]);
  const titles = new Map<string, string>([
    ...placed.map(({ row }): [string, string] => [row.key, row.title]),
    ...sessionRows.map(({ one }): [string, string] => [one.id, one.title]),
  ]);

  const fixFirst = [...pareto.fixFirst.entries()].sort((a, b) => a[1] - b[1]).map(([id]) => id);
  // A fix of its own: the row's button opens a fix, or the session issue's proven fix. A fix that
  // only shares a tool with it does not count.
  const fixable = new Set<string>([
    ...placed
      .filter(({ row }) => row.action.kind === "fix" || row.action.kind === "description")
      .map(({ row }) => row.key),
    ...sessionRows.map(({ one }) => one.id),
  ]);
  const withFix = fixFirst.filter((id) => fixable.has(id));
  /** 1 when the group holds the first issue to fix. */
  const leads = (category: GroupCategory): number =>
    fixFirst[0] !== undefined &&
    (category.rows.some((one) => one.key === fixFirst[0]) ||
      category.sessionRows.some((one) => one.id === fixFirst[0]))
      ? 1
      : 0;
  const levels: readonly ShownGroup[] = [...PROBLEM_GROUPS, "tidying"];
  const categories = levels
    .map((level): GroupCategory => {
      const own = placed.filter((one) => one.group === level).map((one) => one.row);
      const sessions = sessionRows.filter((one) => one.group === level).map((one) => one.one);
      const early = own.filter((row) => row.tone === "early").length;
      const pointed = own.filter((row) => row.points !== undefined);
      const lost = score
        ? Math.round(pointed.reduce((sum, row) => sum + (row.points ?? 0), 0))
        : null;
      return {
        level,
        label: level === "tidying" ? TIDYING_LABEL : PROBLEM_GROUP_LABELS[level],
        lost,
        rates: (score?.pillars ?? [])
          .filter(({ pillar }) => PILLAR_GROUP[pillar] === level)
          .map(({ pillar, good, n }) => ({ pillar, label: PILLAR_LABEL[pillar], good, n })),
        rows: own,
        sessionRows: sessions,
        issues: own.length - early + sessions.length,
        early,
        healthy: own.length === 0 && sessions.length === 0,
        quiet: level === "tidying",
      };
    })
    // Only the groups with something to show: the list never fills with empty headings.
    .filter((category) => !category.healthy)
    // Tidying last, whatever it costs; the group of the first issue to fix leads the rest; then
    // most points first.
    .sort(
      (a, b) =>
        Number(a.quiet) - Number(b.quiet) ||
        leads(b) - leads(a) ||
        (b.lost ?? 0) - (a.lost ?? 0) ||
        b.issues - a.issues,
    );

  return {
    categories,
    pareto,
    fixFirst,
    withFix,
    notes: Object.fromEntries(
      fixFirst.flatMap((id) => {
        const note = firstNote(pareto, id, fixable.has(id));
        return note ? [[id, note]] : [];
      }),
    ),
    sentence: groupedParetoSentence(pareto, titles, new Set(withFix)),
    lead: groupedParetoLead(pareto, titles, new Set(withFix)),
  };
}
