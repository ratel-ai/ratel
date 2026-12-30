import {
  type BoundReadDb,
  supplementaryReadTimeoutMs,
  withStatementTimeout,
} from "@/lib/platform/db/statement-timeout";
import { getAgentHealthLimits } from "@/lib/platform/entitlements";
import type { Organization } from "@/lib/platform/organizations";
import { PROBLEM_GROUPS, type ProblemGroup } from "@/lib/readings/trace-problems/groups";
import type { ProblemKind, ProblemMetric } from "@/lib/readings/trace-problems/types";
import type { TraceSignalRow, TraceSignalRunRow } from "@/lib/readings/trace-signals/schema";
import { loadCatalogNames } from "@/lib/readings/trace-signals/signals/analysis-context";
import { evidenceSpanDays } from "@/lib/readings/trace-signals/signals/project-metrics";
import { latestSignalRun, listOpenSignals } from "@/lib/readings/trace-signals/signals/queries";
import { SIGNAL_KINDS, type SignalKind } from "@/lib/readings/trace-signals/view";
import { loadWorkflowLabels } from "@/lib/readings/trace-signals/workflows/label-queries";
import type { WorkflowLabels } from "@/lib/readings/trace-signals/workflows/name";
import type { IssueInput } from "@/lib/views/fixes/build";
import { issueHref } from "@/lib/views/fixes/href";
import { issueInputs } from "@/lib/views/fixes/load";
import { parseRunSummary } from "@/lib/views/health/signals/page-view";

/**
 * Agent health's own issues on the Session issues page. Agent health reads
 * the turn ledger and finds what is wrong with retrieval, tools and tasks;
 * Session issues reads the events and finds what goes wrong inside sessions.
 * Both are listed here under the same groups, so a reader has one list.
 *
 * - An issue of Agent health that a session issue already tells (the same
 *   tool failing, repeating or slow) is not a second row: the session issue's
 *   Panel names it and links to it.
 * - The rest are rows of their own, marked Agent health, in the group of the
 *   fix they lead to. They open on Agent health, where their evidence is.
 * - The two kinds about intents stay on Intents.
 *
 * Nothing is stored and Agent health is not changed: its issues are read as
 * Fixes reads them, cut to what the plan shows.
 */

/** The group each kind of Agent health issue is listed under; null stays off this page. */
export const SIGNAL_SESSION_GROUP: Readonly<Record<SignalKind, ProblemGroup | null>> = {
  // The agent cannot find, name or use the tool it needs.
  first_try_miss: "tools",
  buried_tool: "tools",
  magnet: "tools",
  dead_tool: "tools",
  sibling_confusion: "tools",
  no_follow_through: "tools",
  abandoned_search: "tools",
  unstable_intent: "tools",
  empty_result: "tools",
  unknown_tool: "tools",
  unused_tool: "tools",
  blocked_action: "tools",
  // The same steps again and again.
  sequence_chain: "repeated_work",
  workflow_fixed_chain: "repeated_work",
  repeat_invoke: "repeated_work",
  // Failing.
  error_loop: "errors",
  system_turn_failing: "errors",
  agent_failing: "errors",
  workflow_failing: "errors",
  // The agent stuck, or correcting itself.
  identical_retry: "confusion",
  tool_switch: "confusion",
  self_correcting: "confusion",
  // Slow.
  latency_outlier: "latency",
  wait_heavy: "latency",
  long_turn: "latency",
  workflow_slow: "latency",
  // Tokens.
  padding_share: "cost",
  token_heavy: "cost",
  // About intents: they stay on Intents.
  fragmented_intents: null,
  cooccurring_intents: null,
  // Read from runs without content, for a tool provider: upstream's page does not list these
  // kinds, so they are left to Agent health until a group is decided for each.
  release_failing: null,
  caller_misuse: null,
  tool_mostly_failing: null,
  gave_up_after_failure: null,
  stalled_calls: null,
  telemetry_gap: null,
};

/** Why a kind of Agent health issue stays out of the one list (`sessionIssues`). */
export type OneListOut = "not_an_issue" | "on_intents";

export const ONE_LIST_OUT_REASONS: Readonly<Record<OneListOut, string>> = {
  not_an_issue: "It says the traces are missing, not that the agent does something wrong.",
  on_intents: "It is about how people ask, and stays on the Intents page.",
};

/** The kinds the session list leaves to Agent health, placed in the one list (or kept out, with a reason). */
const ONE_LIST_ONLY: Readonly<Partial<Record<SignalKind, ProblemGroup | OneListOut>>> = {
  release_failing: "errors",
  gave_up_after_failure: "errors",
  tool_mostly_failing: "tools",
  caller_misuse: "tools",
  stalled_calls: "latency",
  telemetry_gap: "not_an_issue",
  fragmented_intents: "on_intents",
  cooccurring_intents: "on_intents",
};

/**
 * Where each kind of Agent health issue goes in the one list: one of the 7 groups, or a stated
 * reason to stay out. Null is a kind with neither, which a test refuses.
 */
export const ONE_LIST_PLACEMENT: Readonly<Record<SignalKind, ProblemGroup | OneListOut | null>> =
  Object.fromEntries(
    SIGNAL_KINDS.map((kind) => [kind, ONE_LIST_ONLY[kind] ?? SIGNAL_SESSION_GROUP[kind]]),
  ) as Record<SignalKind, ProblemGroup | OneListOut | null>;

type CallsOf = (issue: Pick<IssueInput, "impact" | "metrics">) => number;
const impactCalls: CallsOf = (issue) => issue.impact;
const metric = (issue: Pick<IssueInput, "metrics">, key: string): number => {
  const value = issue.metrics[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
};

/**
 * The calls each kind of Agent health issue counts, as its detector counts them (`sessionIssues`):
 * failed, blocked, extra or slow calls. Null is a kind that counts no calls (turns, runs, tools,
 * listings or tokens): it is listed after the ranked rows, outside the Pareto. No figure is made up.
 */
export const HEALTH_CALLS: Readonly<Record<SignalKind, CallsOf | null>> = {
  // Failed calls.
  error_loop: (issue) => metric(issue, "errors"),
  agent_failing: impactCalls,
  tool_mostly_failing: impactCalls,
  caller_misuse: impactCalls,
  empty_result: impactCalls,
  // Blocked calls, and calls to a name that is not a tool.
  blocked_action: impactCalls,
  unknown_tool: impactCalls,
  // Extra calls: searched again, searched for nothing, called again, called the wrong sibling.
  first_try_miss: impactCalls,
  abandoned_search: impactCalls,
  repeat_invoke: impactCalls,
  sibling_confusion: impactCalls,
  // Slow calls.
  wait_heavy: impactCalls,
  stalled_calls: impactCalls,
  latency_outlier: (issue) => Math.round(metric(issue, "slowShare") * metric(issue, "calls")),
  // Turns.
  identical_retry: null,
  self_correcting: null,
  tool_switch: null,
  system_turn_failing: null,
  long_turn: null,
  buried_tool: null,
  no_follow_through: null,
  token_heavy: null,
  // A pair's calls counted with a share of the turns between them: not a count of calls.
  sequence_chain: null,
  // Runs and tasks.
  release_failing: null,
  gave_up_after_failure: null,
  workflow_fixed_chain: null,
  workflow_failing: null,
  workflow_slow: null,
  // Tools, listings, searches and tokens.
  dead_tool: null,
  unused_tool: null,
  magnet: null,
  padding_share: null,
  unstable_intent: null,
  // Out of the list.
  telemetry_gap: null,
  fragmented_intents: null,
  cooccurring_intents: null,
};

/** The calls an issue of Agent health counts; null when its kind counts none. */
export function healthCalls(issue: Pick<IssueInput, "kind" | "impact" | "metrics">): number | null {
  const of = knownKind(issue.kind) ? HEALTH_CALLS[issue.kind] : null;
  return of ? Math.max(0, Math.round(of(issue))) : null;
}

/** The group a kind is listed under in the one list; null when it stays out. */
export function oneListGroup(kind: string): ProblemGroup | null {
  const place = knownKind(kind) ? ONE_LIST_PLACEMENT[kind] : null;
  return place !== null && (PROBLEM_GROUPS as readonly string[]).includes(place)
    ? (place as ProblemGroup)
    : null;
}

/** One issue of Agent health as a row of the Session issues list. */
export interface HealthIssueRow {
  /** `health:<issue id>`: apart from every session issue's id. */
  id: string;
  signalId: string;
  kind: string;
  /** Three to six plain words, as Agent health titles it. */
  title: string;
  group: ProblemGroup;
  /** The claim with its numbers, and what it costs today. */
  claim: string;
  cost: string;
  /** How many times it was counted. */
  times: number;
  toolIds: readonly string[];
  /** The issue on Agent health. */
  href: string;
  /** Set in the one list only (`sessionIssues`), so both sources sort together. */
  severity?: number;
  impact?: number;
  n?: number;
  totalTurns?: number;
  /** The calls it counts (`HEALTH_CALLS`); null when its kind counts none. */
  calls?: number | null;
}

/** An issue of Agent health that a session issue already tells, named in that issue's Panel. */
export interface HealthMatch {
  signalId: string;
  title: string;
  href: string;
}

/** A session issue, as much of it as the matching reads. */
export interface MatchableIssue {
  id: string;
  kind: ProblemKind;
  toolIds: readonly string[];
  metrics: Readonly<Record<string, ProblemMetric>>;
}

/** The session issue kinds that tell the same thing as each kind of Agent health issue, about the same tool. */
const SAME_AS: Readonly<Partial<Record<string, readonly ProblemKind[]>>> = {
  error_loop: ["error_group", "retry_while_failing"],
  identical_retry: ["retry_while_failing"],
  self_correcting: ["retry_while_failing"],
  repeat_invoke: ["repeated_call"],
  latency_outlier: ["slow_call"],
  wait_heavy: ["slow_call"],
  unknown_tool: ["guessed_tool"],
  abandoned_search: ["search_run"],
  sequence_chain: ["chained_calls"],
};

/** Whether a session issue tells what this issue of Agent health tells: a kind that matches, about the same tool. */
export function sameIssue(
  health: Pick<IssueInput, "kind" | "toolIds" | "subjectKey" | "taskId">,
  session: MatchableIssue,
): boolean {
  if (!SAME_AS[health.kind]?.includes(session.kind)) return false;
  // Searches that end without a call are about no one tool.
  if (health.kind === "abandoned_search") return true;
  // A name the agent asks for that is not a tool: the session issue keeps the name it asked for.
  if (health.kind === "unknown_tool")
    return (
      session.metrics.requested === health.subjectKey ||
      health.toolIds.some((id) => session.toolIds.includes(id))
    );
  // A chain of two tools: the same two, whichever order Agent health names them in.
  if (health.kind === "sequence_chain")
    return (
      health.toolIds.length === 2 &&
      session.toolIds.length === 2 &&
      health.toolIds.every((id) => session.toolIds.includes(id))
    );
  // A task's own issue is about the task, not one tool of it.
  if (health.taskId !== null || health.toolIds.length !== 1) return false;
  return session.toolIds.length === 1 && session.toolIds[0] === health.toolIds[0];
}

/** The share of a tool's failed turns that must be unchanged retries for that issue to tell its error. */
const RETRIES_TELL_ERROR = 0.5;

/**
 * Whether an issue of Agent health tells an error that is not listed itself (`unlisted`): the
 * agent's loop on it, or the same call sent again in most of the turns where the tool failed. Pure.
 */
export function tellsError(
  health: Pick<IssueInput, "kind" | "toolIds" | "subjectKey" | "taskId" | "metrics">,
  error: MatchableIssue,
): boolean {
  if (sameIssue(health, error)) return true;
  const { share } = health.metrics;
  return (
    health.kind === "identical_retry" &&
    typeof share === "number" &&
    share >= RETRIES_TELL_ERROR &&
    sameIssue(health, { ...error, kind: "retry_while_failing" })
  );
}

export interface HealthIssueRows {
  /** Agent health's issues no session issue tells, worst first as Agent health orders them. */
  rows: HealthIssueRow[];
  /** By session issue id: the issues of Agent health it tells too. An error not listed itself: the ones that tell it. */
  matched: Record<string, HealthMatch[]>;
}

function knownKind(kind: string): kind is SignalKind {
  return kind in SIGNAL_SESSION_GROUP;
}

/** Agent health's open issues as rows, and the ones the listed session issues already tell. Pure. */
export function healthIssueRows(
  projectId: string,
  issues: readonly IssueInput[],
  session: readonly MatchableIssue[],
  options: { oneList?: boolean; unlisted?: readonly MatchableIssue[] } = {},
): HealthIssueRows {
  const rows: HealthIssueRow[] = [];
  const matched: Record<string, HealthMatch[]> = {};
  for (const issue of issues) {
    // A kind this build has no group for is left to Agent health; the one list places all but three.
    const group = options.oneList
      ? oneListGroup(issue.kind)
      : knownKind(issue.kind)
        ? SIGNAL_SESSION_GROUP[issue.kind]
        : null;
    if (group === null) continue;
    const href = issueHref(projectId, issue.id);
    const tell = (one: MatchableIssue) => {
      matched[one.id] ??= [];
      matched[one.id]?.push({ signalId: issue.id, title: issue.title, href });
    };
    const same = session.filter((one) => sameIssue(issue, one));
    if (same.length > 0) {
      same.forEach(tell);
      continue;
    }
    // Not listed itself, so the row stays and tells the error.
    options.unlisted?.filter((one) => tellsError(issue, one)).forEach(tell);
    rows.push({
      id: `health:${issue.id}`,
      signalId: issue.id,
      kind: issue.kind,
      title: issue.title,
      group,
      claim: issue.claim,
      cost: issue.cost,
      times: issue.n,
      toolIds: issue.toolIds,
      href,
      ...(options.oneList
        ? {
            severity: issue.severity,
            impact: issue.impact,
            n: issue.n,
            totalTurns: issue.totalTurns,
            calls: healthCalls(issue),
          }
        : {}),
    });
  }
  return { rows, matched };
}

/** A row of the one list: a session issue, or one of Agent health's own. */
export type OneListRow<S extends { id: string }> = S | HealthIssueRow;

/**
 * Both sources in one order (`sessionIssues`), by one figure: calls affected for the
 * default order (share), times, or sessions. Agent health's rows read their calls and times; they
 * have no sessions. Rows without the figure come last, whichever way: the session rows first in
 * the order they came, then Agent health's, worst first as it orders them. Pure.
 */
export function oneIssueList<S extends { id: string }>(
  session: readonly S[],
  health: readonly HealthIssueRow[],
  sort: { by: string; dir: "asc" | "desc"; figure: (row: S) => number | null },
): OneListRow<S>[] {
  const worstFirst = [...health].sort(
    (a, b) => (b.severity ?? 0) - (a.severity ?? 0) || (b.impact ?? 0) - (a.impact ?? 0),
  );
  const healthFigure = (row: HealthIssueRow): number | null =>
    sort.by === "times" ? row.times : sort.by === "share" ? (row.calls ?? null) : null;
  const figureOf = (row: OneListRow<S>): number | null => {
    const value = isHealthRow(row) ? healthFigure(row) : sort.figure(row as S);
    // Calls are ranked only when there are some.
    return sort.by === "share" && value !== null && value <= 0 ? null : value;
  };
  const all: OneListRow<S>[] = [...session, ...worstFirst];
  const at = new Map(all.map((row, index) => [row.id, index]));
  const tie = (a: OneListRow<S>, b: OneListRow<S>) => (at.get(a.id) ?? 0) - (at.get(b.id) ?? 0);
  return all.sort((a, b) => {
    const x = figureOf(a);
    const y = figureOf(b);
    if (x === null || y === null) return x === y ? tie(a, b) : x === null ? 1 : -1;
    return (sort.dir === "asc" ? x - y : y - x) || tie(a, b);
  });
}

/** Whether a row of the one list is one of Agent health's own. */
export const isHealthRow = (row: { id: string }): row is HealthIssueRow => "signalId" in row;

/** How many of the rows each group holds. */
export function healthGroupCounts(
  rows: readonly HealthIssueRow[],
): Partial<Record<ProblemGroup, number>> {
  const counts: Partial<Record<ProblemGroup, number>> = {};
  for (const row of rows) counts[row.group] = (counts[row.group] ?? 0) + 1;
  return counts;
}

/**
 * Agent health's open issues in their own words, cut to what the plan shows:
 * the reads Fixes makes for them, each under a statement timeout. Throws on
 * failure; the page falls back to the session issues alone.
 */
export async function loadHealthIssues(
  projectId: string,
  organization: Organization,
  db?: BoundReadDb,
): Promise<IssueInput[]> {
  const read = <T>(
    operation: string,
    load: (tx: BoundReadDb) => Promise<T>,
    timeoutMs?: number | null,
  ) =>
    withStatementTimeout(load, {
      operation,
      ...(db ? { db } : {}),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    });
  const supplementary = supplementaryReadTimeoutMs();
  const [rows, names, run, labels] = await Promise.all([
    read<TraceSignalRow[]>("session_issues_health_issues", (tx) => listOpenSignals(projectId, tx)),
    read("session_issues_catalog_names", (tx) => loadCatalogNames(projectId, tx)),
    read<TraceSignalRunRow | null>("session_issues_signal_run", (tx) =>
      latestSignalRun(projectId, tx, "completed"),
    ),
    read<WorkflowLabels>(
      "session_issues_task_labels",
      (tx) => loadWorkflowLabels(projectId, tx),
      supplementary,
    ).catch(() => new Map() as WorkflowLabels),
  ]);
  const summary = run ? parseRunSummary(run.summary) : null;
  const spanDays =
    run && summary
      ? evidenceSpanDays(summary.daily, run.windowEnd, run.windowDays) || run.windowDays
      : 30;
  const shown = getAgentHealthLimits(organization).agentHealthSignalsShown;
  return issueInputs(
    rows.slice(0, Number.isFinite(shown) ? Math.max(0, Math.floor(shown)) : undefined),
    names,
    spanDays,
    labels,
  );
}
