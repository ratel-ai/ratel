import { compareProblems } from "@/lib/readings/trace-problems/analyze";
import type { TelemetryGap } from "@/lib/readings/trace-problems/capabilities";
import { problemAdvice } from "@/lib/readings/trace-problems/copy";
import type { WithheldCount } from "@/lib/readings/trace-problems/evidence";
import {
  PROBLEM_GROUPS,
  type ProblemGroup,
  problemAlso,
  problemGroup,
} from "@/lib/readings/trace-problems/groups";
import type { MinorCount } from "@/lib/readings/trace-problems/importance";
import {
  type ErrorIncident,
  type IssueWhereabouts,
  PROBLEM_KINDS,
  type Problem,
  type ProblemAnalysis,
  type ProblemKind,
  type ProblemTotals,
} from "@/lib/readings/trace-problems/types";
import {
  type CauseWaste,
  EMPTY_WASTE,
  vitalFew,
  type WasteTokens,
} from "@/lib/readings/trace-problems/waste";
import type { FoundIssueRow } from "../issue-judge/found-rows";
import type { ReadIssueRow } from "../issue-judge/read-questions";
import { isLookAtRow, type ShownFinding, shownFinding } from "../issue-judge/shown";
import type { IssueFinding } from "../issue-judge/store";
import type { ProblemSort, ProblemSortDirection, ProblemsQuery } from "./paths";

/**
 * What the Session issues page shows: the window's totals, how long each of
 * the two lists is, and the open list in the order the URL asks for. Pure:
 * a reading and a query in, the page out. Only the open list is carried, and
 * without the session ids behind each row, so the page stays small however
 * many sessions were read.
 */

/** Bursts carried per row, newest first. */
export const MAX_BURST_ROWS = 10;

export type ProblemsPageState = "ready" | "empty" | "unavailable";

/** One burst of an error, without the ids of every session it hit. */
export type BurstRow = Omit<ErrorIncident, "sessionIds">;

export type IssueRow = Omit<Problem, "incidents"> & {
  /** Set on `error_burst`: the newest bursts, at most {@link MAX_BURST_ROWS} (`occurrences` counts them all). */
  bursts: readonly BurstRow[];
  /** The fix the issue leads to (`groups.ts`): the section it is listed under. */
  group: ProblemGroup;
  /** Other groups it also touches, shown beside it. */
  also: readonly ProblemGroup[];
  /**
   * What it wastes, every call counted once (the Pareto's figures, so a row
   * and its cause in Fix these first always agree); null when its calls are
   * counted under another issue (a burst or a retry run, under its error) or
   * none went to waste (a guessed name that still ran a tool).
   */
  waste: IssueWaste | null;
  /**
   * What the issue judge found and proved (`sessionIssueModel`): set only on a real issue whose
   * cause passed its check on the traces. Absent with the switch off, and on any other finding.
   */
  finding?: ShownFinding;
};

/** One issue's part of the waste, as Fix these first counts it. */
export type IssueWaste = Pick<
  CauseWaste,
  "share" | "wastedCalls" | "wastedMs" | "wastedBytes" | "failedCalls" | "tokens"
> &
  Partial<Pick<CauseWaste, "costUsd">>;

export type ProblemsList =
  /** Ordered by the query: by default each issue's share of the waste, so the Pareto's few come first. */
  { view: "issues"; rows: readonly IssueRow[] };

export interface ProblemsCap {
  rowLimit: number;
  /** Epoch ms of the oldest row that was read: nothing before it was. */
  since: number;
}

/** One of the few causes behind most of the waste, with what fixing it saves and what to change. */
export type FocusCause = CauseWaste & {
  /** Its share plus every larger one's, in [0, 1]. */
  cumulative: number;
  /** What to change, in one sentence; null when the issue is not listed. */
  advice: string | null;
};

/**
 * The Pareto of the window: the fewest causes that make up most of the waste,
 * what fixing them would save, and every cause's share for the chart. Null
 * when nothing was wasted.
 */
export interface ProblemsFocus {
  causes: readonly FocusCause[];
  /** Their part of all waste, in [0, 1]. */
  share: number;
  /** How many causes waste anything at all. */
  causeCount: number;
  /** The chart's bars, largest first: one per cause, the long tail folded into the last. */
  bars: readonly ParetoBar[];
  /** What fixing the few would save, and that as a share of the window's whole. */
  saves: {
    calls: number;
    callsOfAll: number;
    ms: number;
    msOfAll: number;
    bytes: number;
    bytesOfAll: number;
    failedCalls: number;
    failedOfAll: number;
    /** Model spend on the wasted calls; null when no priced model call was sent. */
    costUsd: number | null;
    costOfAll: number | null;
    /** Tokens of the wasted calls (measured or estimated, see `tokensMeasured`), and their part of all tokens. */
    tokens: WasteTokens;
    tokensOfAll: number;
  };
  /** Whether tokens come from the model calls sent, or are estimated from the arguments the calls carried. */
  tokensMeasured: boolean;
}

/** One bar of the Pareto chart: a cause, or the causes folded into the last bar. */
export interface ParetoBar {
  /** 1-based rank of the first cause in the bar. */
  from: number;
  /** 1-based rank of the last; equal to `from` for one cause. */
  to: number;
  /** Set on a bar of one cause. */
  cause: (Pick<CauseWaste, "kind" | "toolIds" | "group"> & { template: string | null }) | null;
  /** The bar's part of all waste, in [0, 1]. */
  share: number;
  /** Model spend on the bar's wasted calls; null when no priced model call was sent. */
  costUsd: number | null;
  tokens: WasteTokens;
  /** Its share plus every bar's before it, in [0, 1]. */
  cumulative: number;
}

/** Bars the chart draws at most; past it the rest fold into the last one. */
export const MAX_PARETO_BARS = 40;

/** The share of all waste the few must reach: as many issues as it takes, however many that is. */
export const FOCUS_TARGET = 0.8;

/** An issue a person archived (`sessionIssues`): out of the list and the Pareto, listed under "Archived". */
export type ArchivedIssueRow = IssueRow & {
  /** ISO time it was archived. */
  archivedAt: string;
};

export interface ProblemsPageModel {
  projectId: string;
  state: ProblemsPageState;
  query: ProblemsQuery;
  totals: ProblemTotals;
  /** Set when the window held more rows than one read takes. */
  capped: ProblemsCap | null;
  /** How long each list is, whatever the kind filter. */
  counts: { issues: number };
  /** What the window's sessions sent at all: a column nobody has a figure for is left out. */
  /** `tokens` is false when the window has none; `tokensMeasured` says whether they come from model calls or are estimated from arguments. */
  sent: { tokens: boolean; tokensMeasured: boolean; args: boolean };
  /** The kinds the issues list holds and how many of each, in the order of {@link PROBLEM_KINDS}. */
  kinds: readonly { kind: ProblemKind; count: number }[];
  /** The groups the issues list holds and how many of each, in the order of {@link PROBLEM_GROUPS}, whatever the filter. */
  groups: readonly { group: ProblemGroup; count: number }[];
  /** The few causes behind most of the waste; null when nothing was wasted. */
  focus: ProblemsFocus | null;
  list: ProblemsList;
  /** What the telemetry lacks for the rules to judge it, with what to send; empty when nothing is missing. */
  gaps: readonly TelemetryGap[];
  /** Issues not shown for want of evidence, by reason; empty when none were withheld. */
  withheld: readonly WithheldCount[];
  /** Issues with evidence that are too small for a row, by kind; empty when there are none. */
  minor: readonly MinorCount[];
  /** Archived issues the window holds (`sessionIssues`), left out of everything above; absent with the switch off. */
  archived?: readonly ArchivedIssueRow[];
  /**
   * Rows "To look at" the issue judge read as the agent's usual way of working (`sessionIssueModel`):
   * out of the list and the Pareto, counted with the held-back patterns (`withheld`, reason
   * `judged_normal`) and listed there. Absent with the switch off.
   */
  judgedNormal?: readonly IssueRow[];
  /**
   * Questions a model read in enough runs (`sessionIssueModel`), from storage: at tier Hypothesis,
   * not counted in calls, outside the Pareto. The group and kind filters apply. Absent with the switch off.
   */
  reads?: readonly ReadIssueRow[];
  /** Of those, the archived ones (`sessionIssues`), for "Archived (N)". */
  archivedReads?: readonly ReadIssueRow[];
  /**
   * Issues Ratel's agent found and a count over the runs proved (`sessionIssueModel`), from
   * storage: not counted in calls, outside the Pareto. Absent with the switch off.
   */
  found?: readonly FoundIssueRow[];
  /** Of those, the archived ones (`sessionIssues`). */
  archivedFound?: readonly FoundIssueRow[];
  /** Where each listed issue and failed call happened, when the read asked for it. Server only: never sent to a client component. */
  whereabouts?: IssueWhereabouts;
  /**
   * Errors the list leaves out as unclear or too small (`ProblemAnalysis.unlisted`),
   * without the archived ones. `task-issues/` lists one that hurts tasks in enough sessions. Set with `whereabouts`.
   */
  unlisted?: readonly IssueRow[];
}

const EMPTY_TOTALS: ProblemTotals = {
  sessions: 0,
  sessionsWithProblems: 0,
  calls: 0,
  errors: 0,
  noDetailErrors: 0,
  unfinishedCalls: 0,
  toolMs: 0,
  waitedMs: 0,
  failedMs: 0,
  costUsd: null,
  pricedSessions: 0,
  tokens: 0,
  tokensMeasured: false,
  cachedTokens: 0,
};

export const EMPTY_PROBLEM_ANALYSIS: ProblemAnalysis = {
  totals: EMPTY_TOTALS,
  problems: [],
  errors: [],
  sessions: [],
  waste: EMPTY_WASTE,
};

type Compare<T> = (a: T, b: T) => number;

/**
 * Rows by one figure in a direction. A row with no figure (no cost was sent)
 * comes last in both directions, and equal rows keep the list's own order.
 */
function byFigure<T>(
  figure: (row: T) => number | null,
  dir: ProblemSortDirection,
  tie: Compare<T>,
): Compare<T> {
  return (a, b) => {
    const x = figure(a);
    const y = figure(b);
    if (x === null || y === null) return x === y ? tie(a, b) : x === null ? 1 : -1;
    return (dir === "asc" ? x - y : y - x) || tie(a, b);
  };
}

/** What each issue sort orders by; share is the issue's part of the waste (none last, whichever way). */
function issueFigures(
  waste: ReadonlyMap<string, CauseWaste>,
): Readonly<Record<ProblemSort<"issues">, (row: Problem) => number | null>> {
  return {
    share: (row) => waste.get(row.id)?.share ?? null,
    sessions: (row) => row.sessions,
    times: (row) => row.occurrences,
  };
}

/** The figure the URL names, or the list's default when it names one of another list. */
function figureOf<T>(
  figures: Readonly<Record<string, (row: T) => number | null>>,
  sort: string,
): (row: T) => number | null {
  return figures[sort] ?? Object.values(figures)[0]!;
}

const burstRow = ({ sessionIds: _sessionIds, ...burst }: ErrorIncident): BurstRow => burst;
const burstRows = (incidents: readonly ErrorIncident[] | undefined): BurstRow[] =>
  (incidents ?? []).slice(0, MAX_BURST_ROWS).map(burstRow);

function issueWaste(cause: CauseWaste | undefined): IssueWaste | null {
  if (!cause) return null;
  const { share, wastedCalls, wastedMs, wastedBytes, failedCalls, tokens, costUsd } = cause;
  return { share, wastedCalls, wastedMs, wastedBytes, failedCalls, tokens, costUsd };
}

function issueRow(
  { incidents, ...problem }: Problem,
  waste: ReadonlyMap<string, CauseWaste>,
  findings?: ReadonlyMap<string, IssueFinding>,
): IssueRow {
  const found = findings?.get(problem.id);
  const finding = found ? shownFinding(found) : null;
  return {
    ...problem,
    bursts: burstRows(incidents),
    group: problemGroup(problem),
    also: problemAlso(problem),
    waste: issueWaste(waste.get(problem.id)),
    ...(finding ? { finding } : {}),
  };
}

/** Each issue's part of the waste, by its id. */
const wasteById = (analysis: ProblemAnalysis): ReadonlyMap<string, CauseWaste> =>
  new Map(analysis.waste.causes.map((cause) => [cause.problemId, cause]));

function listOf(
  analysis: ProblemAnalysis,
  query: ProblemsQuery,
  findings?: ReadonlyMap<string, IssueFinding>,
): ProblemsList {
  const { sort, dir } = query;
  const kept = analysis.problems.filter(
    (problem) =>
      (!query.group || problemGroup(problem) === query.group) &&
      (!query.kind || problem.kind === query.kind),
  );
  const waste = wasteById(analysis);
  const rows = kept
    .sort(byFigure(figureOf(issueFigures(waste), sort), dir, compareProblems))
    .map((problem) => issueRow(problem, waste, findings));
  return { view: "issues", rows };
}

const ratio = (part: number, whole: number): number => (whole > 0 ? part / whole : 0);

function barsOf(causes: readonly CauseWaste[]): ParetoBar[] {
  const one = causes.length > MAX_PARETO_BARS ? causes.slice(0, MAX_PARETO_BARS - 1) : causes;
  let cumulative = 0;
  const bars = one.map((cause, index): ParetoBar => {
    cumulative += cause.share;
    return {
      from: index + 1,
      to: index + 1,
      cause: {
        kind: cause.kind,
        toolIds: cause.toolIds,
        group: cause.group,
        template: cause.error?.template ?? null,
      },
      share: cause.share,
      costUsd: cause.costUsd,
      tokens: cause.tokens,
      cumulative: Math.min(1, cumulative),
    };
  });
  if (one.length < causes.length) {
    const tail = causes.slice(one.length);
    const rest = tail.reduce((total, cause) => total + cause.share, 0);
    const restCost = tail.some((cause) => cause.costUsd !== null)
      ? tail.reduce((total, cause) => total + (cause.costUsd ?? 0), 0)
      : null;
    const restTokens = {
      input: tail.reduce((total, cause) => total + cause.tokens.input, 0),
      output: tail.reduce((total, cause) => total + cause.tokens.output, 0),
    };
    bars.push({
      from: one.length + 1,
      to: causes.length,
      cause: null,
      share: rest,
      costUsd: restCost,
      tokens: restTokens,
      cumulative: 1,
    });
  }
  return bars;
}

/** The few causes behind most of the waste, and what fixing them saves. */
export function focusOf(analysis: ProblemAnalysis): ProblemsFocus | null {
  const { waste } = analysis;
  if (waste.causes.length === 0) return null;
  const few = vitalFew(waste, FOCUS_TARGET);
  const byId = new Map(analysis.problems.map((problem) => [problem.id, problem]));
  let cumulative = 0;
  const causes = few.causes.map((cause): FocusCause => {
    cumulative += cause.share;
    const problem = byId.get(cause.problemId);
    return {
      ...cause,
      cumulative: Math.min(1, cumulative),
      advice: problem ? problemAdvice(problem) : null,
    };
  });
  const sum = (of: (cause: CauseWaste) => number) =>
    causes.reduce((total, cause) => total + of(cause), 0);
  const saves = {
    calls: sum((cause) => cause.wastedCalls),
    ms: sum((cause) => cause.wastedMs),
    bytes: sum((cause) => cause.wastedBytes),
    failedCalls: sum((cause) => cause.failedCalls),
  };
  const costUsd = waste.totals.costUsd === null ? null : sum((cause) => cause.costUsd ?? 0);
  const tokens = {
    input: sum((cause) => cause.tokens.input),
    output: sum((cause) => cause.tokens.output),
  };
  // Every listed issue is in the chart: one with no waste of its own (a burst, counted under its error;
  // a guessed name that still ran a tool) is a bar of nothing at the end.
  const counted = new Set(waste.causes.map((cause) => cause.problemId));
  const none = analysis.problems
    .filter((problem) => !counted.has(problem.id))
    .map(
      (problem): CauseWaste => ({
        problemId: problem.id,
        kind: problem.kind,
        group: problemGroup(problem),
        toolIds: problem.toolIds,
        ...(problem.error ? { error: problem.error } : {}),
        wastedCalls: 0,
        wastedMs: 0,
        wastedBytes: 0,
        failedCalls: 0,
        costUsd: null,
        tokens: { input: 0, output: 0 },
        sessions: problem.sessions,
        share: 0,
      }),
    );
  return {
    causes,
    share: few.share,
    causeCount: waste.causes.length + none.length,
    bars: barsOf([...waste.causes, ...none]),
    saves: {
      ...saves,
      callsOfAll: ratio(saves.calls, waste.totals.calls),
      msOfAll: ratio(saves.ms, waste.totals.toolMs),
      bytesOfAll: ratio(saves.bytes, waste.totals.argsBytes),
      failedOfAll: ratio(saves.failedCalls, waste.totals.failedCalls),
      costUsd,
      costOfAll:
        costUsd === null || waste.totals.costUsd === null
          ? null
          : ratio(costUsd, waste.totals.costUsd),
      tokens,
      tokensOfAll: ratio(
        tokens.input + tokens.output,
        waste.totals.tokens.input + waste.totals.tokens.output,
      ),
    },
    tokensMeasured: waste.tokensMeasured,
  };
}

export interface ProblemsPageInput {
  projectId: string;
  query: ProblemsQuery;
  analysis: ProblemAnalysis;
  capped?: ProblemsCap | null;
  /** The archived issues' ids (`kind:subject`) with when each was archived (`sessionIssues`): left out of the page and listed apart. */
  archived?: ReadonlyMap<string, string>;
  /** The issue judge's findings by issue id (`sessionIssueModel`); left out with the switch off. */
  findings?: ReadonlyMap<string, IssueFinding>;
  /** The stored questions a model read (`sessionIssueModel`); left out with the switch off. */
  reads?: readonly ReadIssueRow[];
  /** The issues Ratel's agent found (`sessionIssueModel`); left out with the switch off. */
  found?: readonly FoundIssueRow[];
}

/** The found rows the query lists, the archived ones apart when archiving is on. */
function foundOf(
  found: readonly FoundIssueRow[],
  query: ProblemsQuery,
  archive: boolean,
): { found: FoundIssueRow[]; archivedFound?: FoundIssueRow[] } {
  const shown = found.filter(
    (row) => query.kind === null && (query.group === null || row.group === query.group),
  );
  if (!archive) return { found: shown };
  return {
    found: shown.filter((row) => row.archivedAt === null),
    archivedFound: found.filter((row) => row.archivedAt !== null),
  };
}

/** The read rows the query lists, the archived ones apart when archiving is on. */
function readsOf(
  reads: readonly ReadIssueRow[],
  query: ProblemsQuery,
  archive: boolean,
): { reads: ReadIssueRow[]; archivedReads?: ReadIssueRow[] } {
  const shown = reads.filter(
    (row) => query.kind === null && (query.group === null || row.group === query.group),
  );
  if (!archive) return { reads: shown };
  return {
    reads: shown.filter((row) => row.archivedAt === null),
    archivedReads: reads.filter((row) => row.archivedAt !== null),
  };
}

/** The ids of the rows "To look at" the judge read as the agent's usual way of working. */
function normalIds(
  analysis: ProblemAnalysis,
  findings: ReadonlyMap<string, IssueFinding>,
): Map<string, string> {
  return new Map(
    analysis.problems
      .filter((problem) => isLookAtRow(problem) && findings.get(problem.id)?.normal === true)
      .map((problem) => [problem.id, ""]),
  );
}

/**
 * The reading without the archived issues: out of the issues and of the waste, whose shares are
 * those of what is left, so the Pareto counts only what is listed. Pure.
 */
export function withoutArchived(
  analysis: ProblemAnalysis,
  archived: ReadonlyMap<string, string>,
): { analysis: ProblemAnalysis; archived: Problem[] } {
  if (archived.size === 0) return { analysis, archived: [] };
  const out = analysis.problems.filter((problem) => archived.has(problem.id));
  if (out.length === 0) return { analysis, archived: [] };
  const causes = analysis.waste.causes.filter((cause) => !archived.has(cause.problemId));
  const total = causes.reduce((sum, cause) => sum + cause.share, 0);
  return {
    analysis: {
      ...analysis,
      problems: analysis.problems.filter((problem) => !archived.has(problem.id)),
      waste: {
        ...analysis.waste,
        causes: causes.map((cause) => ({ ...cause, share: total > 0 ? cause.share / total : 0 })),
      },
    },
    archived: out,
  };
}

/** The page of a reading: empty when the window held no session. */
export function buildProblemsPage({
  projectId,
  query,
  analysis: read,
  capped = null,
  archived: archivedKeys,
  findings,
  reads,
  found,
}: ProblemsPageInput): ProblemsPageModel {
  const split = archivedKeys ? withoutArchived(read, archivedKeys) : null;
  const unarchived = split ? split.analysis : read;
  // A row "To look at" the judge read as usual leaves the list, as an archived one does.
  const normal = findings ? withoutArchived(unarchived, normalIds(unarchived, findings)) : null;
  const analysis = normal ? normal.analysis : unarchived;
  const unlisted = read.unlisted ?? [];
  const withheld = analysis.withheld ?? [];
  const perKind = new Map<ProblemKind, number>();
  const perGroup = new Map<ProblemGroup, number>();
  for (const problem of analysis.problems) {
    perKind.set(problem.kind, (perKind.get(problem.kind) ?? 0) + 1);
    const group = problemGroup(problem);
    perGroup.set(group, (perGroup.get(group) ?? 0) + 1);
  }
  return {
    projectId,
    state: analysis.totals.sessions === 0 ? "empty" : "ready",
    query,
    totals: analysis.totals,
    capped,
    counts: { issues: analysis.problems.length },
    sent: {
      tokens: analysis.totals.tokens > 0,
      tokensMeasured: analysis.totals.tokensMeasured,
      args: analysis.sessions.some((session) => session.argsBytes > 0),
    },
    kinds: PROBLEM_KINDS.flatMap((kind) =>
      perKind.has(kind) ? [{ kind, count: perKind.get(kind)! }] : [],
    ),
    groups: PROBLEM_GROUPS.flatMap((group) =>
      perGroup.has(group) ? [{ group, count: perGroup.get(group)! }] : [],
    ),
    focus: focusOf(analysis),
    list: listOf(analysis, query, findings),
    gaps: analysis.gaps ?? [],
    withheld:
      normal && normal.archived.length > 0
        ? [
            ...withheld,
            {
              reason: "judged_normal" as const,
              issues: normal.archived.length,
              sessions: normal.archived.reduce((total, problem) => total + problem.sessions, 0),
            },
          ]
        : withheld,
    minor: analysis.minor ?? [],
    ...(split && archivedKeys
      ? {
          archived: [
            ...split.archived,
            ...unlisted.filter((problem) => archivedKeys.has(problem.id)),
          ].map(
            (problem): ArchivedIssueRow => ({
              ...issueRow(problem, wasteById(read)),
              archivedAt: archivedKeys.get(problem.id) ?? "",
            }),
          ),
        }
      : {}),
    ...(read.unlisted
      ? {
          unlisted: unlisted
            .filter((problem) => !archivedKeys?.has(problem.id))
            .map((problem) => issueRow(problem, wasteById(read))),
        }
      : {}),
    ...(reads ? readsOf(reads, query, archivedKeys !== undefined) : {}),
    ...(found ? foundOf(found, query, archivedKeys !== undefined) : {}),
    ...(normal
      ? { judgedNormal: normal.archived.map((problem) => issueRow(problem, wasteById(read))) }
      : {}),
  };
}
