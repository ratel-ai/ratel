import {
  ERROR_CLASS_LABELS,
  PROBLEM_KIND_LABELS,
  problemAdvice,
  problemLabel,
  problemSummary,
} from "@/lib/readings/trace-problems/copy";
import type { ErrorHint } from "@/lib/readings/trace-problems/hints";
import type {
  ErrorFingerprint,
  Problem,
  ProblemKind,
  ProblemMetric,
  ProblemSeverity,
} from "@/lib/readings/trace-problems/types";
import {
  parseWindowDays,
  WINDOW_DAY_OPTIONS,
  type WindowDays,
} from "@/lib/readings/trace-signals/view";
import { EVIDENCE_LABEL, fixShortTitle, fixTitle, plural, strengthOf } from "./copy";
import type { FixKind } from "./kinds";
import type { StoredWaste } from "./session-effect";
import type { FixEvidence } from "./types";

/**
 * Session issues as fixes (RC-398): each stored session issue that names a
 * change to make (`trace_session_issues`, written by the signal run) becomes
 * one fix, told in the issue's own words (`lib/trace-problems/copy.ts`). An
 * issue that only says where to look (an outage, a service failing by
 * itself) is no fix. Pure.
 */

/** One open stored session issue, as much of it as a fix needs. */
export interface SessionIssueInput {
  /** The stored row's id: its fix is `session:<id>`. */
  id: string;
  kind: ProblemKind;
  subjectKey: string;
  toolIds: readonly string[];
  severity: ProblemSeverity;
  occurrences: number;
  calls: number;
  sessions: number;
  toolMs: number;
  argsBytes: number;
  /** Null when none of its sessions sent a priced model call. */
  costUsd: number | null;
  metrics: Readonly<Record<string, ProblemMetric>>;
  /** Set on error kinds and on retries. */
  error?: ErrorFingerprint;
  /** What the error's message says to change, read by rules; absent when it names nothing, and on rows stored before it was read. */
  hint?: ErrorHint;
  /** What it wastes, every call counted once, as the signal run stored it; absent when it wastes nothing of its own, and on rows stored before it was kept. */
  waste?: StoredWaste;
  /** The window the figures were read over, for the link back to the issue. */
  windowDays: number;
  /** Sessions the signal run kept as its examples; absent when it kept none. */
  exampleSessionIds?: readonly string[];
  /** Epoch ms. */
  firstSeenAt: number;
  lastSeenAt: number;
}

/** The issue as the detection library's sentences read it. */
export function sessionIssueProblem(issue: SessionIssueInput): Problem {
  return {
    id: `${issue.kind}:${issue.subjectKey}`,
    kind: issue.kind,
    subjectKey: issue.subjectKey,
    toolIds: issue.toolIds,
    severity: issue.severity,
    occurrences: issue.occurrences,
    calls: issue.calls,
    sessions: issue.sessions,
    toolMs: issue.toolMs,
    argsBytes: issue.argsBytes,
    costUsd: issue.costUsd,
    // Stored issues keep no tokens; Fixes shows calls, time and spend.
    tokens: 0,
    firstSeenAt: issue.firstSeenAt,
    lastSeenAt: issue.lastSeenAt,
    metrics: issue.metrics,
    examples: [],
    ...(issue.error ? { error: issue.error } : {}),
    ...(issue.hint ? { hint: issue.hint } : {}),
  };
}

/**
 * The fix a session issue names, or null when it names none. An error is read
 * by what its message says: a bare code asks the tool to say why, a rejected
 * argument or a limit asks for a tighter schema, a missing id for a look-up
 * first, a throttle for a batch call, a tool named by the error for telling
 * the two apart, a missing login for connecting the account. A circle asks for
 * one tool that does the round, a run of searches for the tool they look for.
 * A tool's service failing or timing out, an access the agent lacks and a
 * burst say where to look, not what to change. A message the rules cannot
 * classify has no fix, unless its stored hint carries a picked kind
 * (`ErrorHint.decided`; nothing in this edition writes one).
 */
export function sessionIssueFixKind(
  issue: Pick<SessionIssueInput, "kind" | "error"> &
    Pick<Partial<SessionIssueInput>, "hint" | "subjectKey" | "metrics" | "calls">,
): FixKind | null {
  switch (issue.kind) {
    case "recovery_path":
      // What the detour fetched is what the call needs first.
      return "prerequisite";
    case "run_no_answer":
      // What stops the run is in the customer's setup, and nothing in the traces says which change lets it answer.
      // With proven fixes, a driver and runs stopped at the limit name one (`cause-fixes.ts`).
      return null;
    case "answer_truncated":
    case "context_growth":
    case "hidden_error":
    case "fixed_call":
    case "chained_calls":
    case "costlier_model":
    case "never_works":
    case "time_limit_cut":
    case "tool_pending":
    case "empty_answer":
      // A fix is named from the cause, with proven fixes only (`cause-fixes.ts`), not from the kind alone.
      return null;
    case "segment_outlier":
      // One harness calls the tool wrong: the tool's schema and description are what every harness reads.
      return "schema";
    case "change_point":
      // A tool that became slower has a level to come back to. One that started failing names a change when its calls
      // are turned down before any work (what it takes or what it is sent); otherwise it says where to look, like an outage.
      if (issue.subjectKey?.endsWith("|latency")) return "faster";
      return typeof issue.metrics?.fastRejectShare === "number" &&
        issue.metrics.fastRejectShare >= 0.5
        ? "schema"
        : null;
    case "retry_while_failing":
      return "fail-clearly";
    case "repeated_call":
      return "enrich";
    case "slow_call":
      return "faster";
    case "large_arguments":
      return "schema";
    case "guessed_tool":
      return "rename";
    case "error_group": {
      if (!issue.error) return null;
      // A bare code whose failed calls are turned down at once and corrected on the next call: the rule belongs in the schema.
      if (issue.error.noDetail) return correctedOnNextCall(issue) ? "schema" : "fail-clearly";
      switch (issue.error.errorClass) {
        case "validation":
        case "limit":
          return "schema";
        case "not_found":
          return "prerequisite";
        case "rate_limit":
          return "enrich";
        case "wrong_tool":
          // The error already sends the agent to another tool: the descriptions should, before the call.
          return "tell-apart";
        case "not_connected":
          return "connect";
        case "other":
          // The rules could not say what kind of failure it is: the kind its hint carries, when one was kept.
          return issue.hint?.decided?.fix ?? null;
        default:
          return null;
      }
    }
    case "ended_on_failure":
      return "fail-clearly";
    case "call_circle":
      // The round is one job: the change Agent health drafts for a fixed chain.
      return "combine";
    case "search_run":
      return "build";
    case "error_burst":
      return null;
  }
}

const num = (value: ProblemMetric | undefined): number => (typeof value === "number" ? value : 0);

/** Most failures turned down at once, and most followed by a call that worked (`lib/trace-problems/proof.ts`). */
function correctedOnNextCall(
  issue: Pick<Partial<SessionIssueInput>, "metrics" | "calls">,
): boolean {
  const m = issue.metrics ?? {};
  const calls = issue.calls ?? 0;
  return calls > 0 && num(m.rejectedAtOnceShare) >= 0.5 && num(m.recovered) >= 0.5 * calls;
}

/** The fix's title with its tool named, and without (the row shows the tool as a pin). */
export function sessionFixTitles(
  issue: Pick<SessionIssueInput, "kind" | "error" | "metrics" | "hint">,
  kind: FixKind,
  tools: readonly string[],
): { title: string; short: string } {
  const a = tools[0] ?? "the tool";
  const errorClass =
    issue.kind === "error_group" && !issue.error?.noDetail ? issue.error?.errorClass : undefined;
  if (issue.kind === "repeated_call") {
    return num(issue.metrics.duplicates) > 0
      ? {
          title: `Let ${a} say when the agent already has the answer`,
          short: "Say when the answer is already there",
        }
      : { title: `Let one call to ${a} cover the run`, short: "Cover the run in one call" };
  }
  if (kind === "limit" || issue.kind === "hidden_error") {
    // Named from the cause (`cause-fixes.ts`).
    const causeTool = typeof issue.metrics.causeTool === "string" ? issue.metrics.causeTool : null;
    if (issue.kind === "hidden_error")
      return {
        title: `Make ${a} mark a failed result as an error`,
        short: "Mark a failed result as an error",
      };
    if (issue.kind === "answer_truncated")
      return {
        title: "Raise the output limit where answers are cut",
        short: "Raise the output limit",
      };
    if (issue.kind === "context_growth" && causeTool)
      return { title: `Cap or page what ${causeTool} returns`, short: "Cap or page its results" };
    if (issue.kind === "run_no_answer")
      return {
        // Raising the limit is not offered: no run passes it, so no trace shows what a longer run would do.
        title: "Keep a run under its time limit",
        short: "Keep runs under the time limit",
      };
  }
  // No call of it ever worked: most often a login, a key or its service, so the change is to make it
  // work first; retiring it is the fallback when the agent does not need it.
  if (issue.kind === "never_works")
    return { title: `Make ${a} work, or retire it`, short: "Make it work, or retire it" };
  if (issue.kind === "large_arguments")
    return {
      title: `Let ${a} take a reference instead of the content`,
      short: "Take a reference instead of the content",
    };
  if (issue.kind === "guessed_tool") {
    const requested =
      typeof issue.metrics.requested === "string" && issue.metrics.requested.length > 0
        ? issue.metrics.requested
        : null;
    return requested
      ? { title: `Add ${requested} as a name for ${a}`, short: "Add the name the agent asks for" }
      : { title: fixTitle(kind, { tools }), short: fixShortTitle(kind, { tools }) };
  }
  if (issue.kind === "search_run")
    return {
      title: "Give the agent a tool for what it keeps searching for",
      short: "Answer the searches that find nothing",
    };
  if (issue.kind === "recovery_path") {
    // The step to run first: the tool's own server's step when there is one, else the detour.
    const siblings =
      typeof issue.metrics.siblings === "string" && issue.metrics.siblings.length > 0
        ? issue.metrics.siblings.split(", ")
        : [];
    const step = siblings[0] ?? tools.slice(1).join(" and ");
    return { title: `Have the agent run ${step} before ${a}`, short: "Run the step first" };
  }
  if (issue.kind === "segment_outlier") {
    const segment =
      typeof issue.metrics.segment === "string" ? issue.metrics.segment : "one harness";
    // Turned down at once and corrected on the next call: the first call's arguments.
    const failures = num(issue.metrics.segmentFailures);
    if (
      failures > 0 &&
      num(issue.metrics.fastRejectShare) >= 0.5 &&
      num(issue.metrics.nextWorked) >= 0.5 * failures
    ) {
      return {
        title: `Make ${a}'s first call right in ${segment}`,
        short: `Make the first call right in ${segment}`,
      };
    }
    return {
      title: `Make ${a} work in ${segment} as in the others`,
      short: `Make it work in ${segment}`,
    };
  }
  if (issue.kind === "change_point") {
    return issue.metrics.measure === "latency"
      ? {
          title: `Bring ${a} back to its time before the change`,
          short: "Back to its time before the change",
        }
      : {
          title: `Find what changed in what ${a} takes or is sent`,
          short: "Find what changed in its input",
        };
  }
  if (errorClass === "not_connected" && issue.hint?.account)
    return {
      title: `Connect ${issue.hint.account} for ${a}`,
      short: `Connect ${issue.hint.account}`,
    };
  if (errorClass === "wrong_tool")
    return {
      title: `Say in ${a}'s description which tool to use instead`,
      short: "Say which tool to use instead",
    };
  if (errorClass === "not_found")
    return { title: `Have the agent look the id up before ${a}`, short: "Look the id up first" };
  if (errorClass === "rate_limit")
    return { title: `Offer a batch version of ${a}`, short: "Offer a batch version" };
  if (errorClass === "limit")
    return { title: `State ${a}'s limit where the agent reads it`, short: "State its limit" };
  return { title: fixTitle(kind, { tools }), short: fixShortTitle(kind, { tools }) };
}

const SEVERITY_SCORE: Readonly<Record<ProblemSeverity, number>> = {
  high: 0.9,
  medium: 0.6,
  low: 0.3,
};

/** How a session issue's fix ranks among the fixes that resolve an issue: by its severity, then the sessions it was seen in. */
export function sessionFixRank(issue: Pick<SessionIssueInput, "severity" | "sessions">): {
  score: number;
  count: number;
} {
  return { score: SEVERITY_SCORE[issue.severity], count: issue.sessions };
}

function duration(ms: number): string {
  if (ms < 1_000) return `${Math.round(ms).toLocaleString("en-US")} ms`;
  if (ms < 60_000) return `${(Math.round(ms / 100) / 10).toLocaleString("en-US")} s`;
  if (ms < 3_600_000) return `${(Math.round(ms / 6_000) / 10).toLocaleString("en-US")} min`;
  return `${(Math.round(ms / 360_000) / 10).toLocaleString("en-US")} h`;
}

const money = (usd: number): string =>
  usd > 0 && usd < 0.01
    ? "under $0.01"
    : `$${usd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The issue's numbers for the fix's panel: sessions, calls, tool time, model cost when it is known, and its share of the waste when it has one. */
export function sessionFixFigures(
  issue: Pick<SessionIssueInput, "sessions" | "calls" | "toolMs" | "costUsd"> &
    Pick<Partial<SessionIssueInput>, "waste">,
): { label: string; value: string }[] {
  const share = issue.waste && issue.waste.share > 0 ? issue.waste.share : null;
  return [
    { label: "Sessions", value: Math.round(issue.sessions).toLocaleString("en-US") },
    { label: "Calls", value: Math.round(issue.calls).toLocaleString("en-US") },
    { label: "Tool time", value: duration(issue.toolMs) },
    ...(issue.costUsd === null ? [] : [{ label: "Model cost", value: money(issue.costUsd) }]),
    ...(share === null
      ? []
      : [
          {
            label: "Share of waste",
            value: share < 0.01 ? "under 1%" : `${Math.round(share * 100)}%`,
          },
        ]),
  ];
}

/** What the fix stands on: how many sessions it was seen in. */
export function sessionFixEvidence(
  issue: Pick<SessionIssueInput, "sessions" | "calls">,
): FixEvidence {
  const strength = strengthOf(issue.sessions);
  return {
    strength,
    label: EVIDENCE_LABEL[strength],
    detail: `Seen in ${plural(issue.sessions, "session", "sessions")} · ${plural(issue.calls, "call", "calls")}`,
  };
}

/** The issue in the words Fixes shows it: what it is called, what happened in numbers, and what to change. */
export function sessionIssueWords(issue: SessionIssueInput): {
  title: string;
  claim: string;
  change: string;
} {
  const problem = sessionIssueProblem(issue);
  const label =
    issue.kind === "error_group" ? PROBLEM_KIND_LABELS[issue.kind] : problemLabel(issue);
  // An error is named by what its message says went wrong, so two errors of one tool stay apart.
  const title =
    issue.kind === "error_group" && issue.error
      ? `${label}: ${ERROR_CLASS_LABELS[issue.error.errorClass].toLowerCase()}`
      : label;
  return { title, claim: problemSummary(problem), change: problemAdvice(problem) };
}

const DAY_MS = 86_400_000;

/** What the Session issues page can show the reader: the plan's longest window, and when Fixes is read. */
export interface SessionIssueWindow {
  /** The plan's Agent health window in days (`agentHealthWindowDays`). */
  planDays: number;
  /** Epoch ms. */
  now: number;
  /** Agent health lists the session issues itself (`sessionIssues`): links open it, not Session issues. */
  onAgentHealth?: boolean;
}

export interface SessionIssueLink {
  /** The window the link asks for: never longer than the plan allows. */
  days: WindowDays;
  /** Whether the issue's last sighting is inside a window the plan allows, so its Panel can open. */
  visible: boolean;
  /** Open Agent health, where the issue is listed (`sessionIssues`), not the Session issues page. */
  onAgentHealth?: boolean;
}

/**
 * The window a fix's link to its issue opens Session issues on. The signal
 * run can read further back than the plan shows (a 30-day run on a 7-day
 * plan), and the page reads the plan's window: the link takes the run's
 * window cut to the plan, widened to the first window the plan allows that
 * still holds the issue's last sighting. When none does, the issue cannot be
 * shown: the link opens the page without a Panel. With no plan given, the
 * run's own window stands.
 */
export function sessionIssueLink(
  issue: Pick<SessionIssueInput, "windowDays" | "lastSeenAt">,
  window?: SessionIssueWindow | null,
): SessionIssueLink {
  const planDays = window ? window.planDays : issue.windowDays;
  const start = parseWindowDays(String(issue.windowDays), planDays);
  if (!window) return { days: start, visible: true };
  const holds = WINDOW_DAY_OPTIONS.filter((days) => days >= start && days <= planDays).find(
    (days) => issue.lastSeenAt >= window.now - days * DAY_MS,
  );
  const where = window.onAgentHealth ? { onAgentHealth: true } : {};
  return holds === undefined
    ? { days: start, visible: false, ...where }
    : { days: holds, visible: true, ...where };
}

/**
 * The window a fix's links to its issue's sessions open on (`sessionIssues`). Those links carry no
 * time of their own, so the session page reads the window back from now: it must reach the oldest
 * session the issue names, which can be up to the issue's own window before its last sighting. The
 * first window the plan allows that does; the issue link's window when none does.
 */
export function sessionExamplesDays(
  issue: Pick<SessionIssueInput, "windowDays" | "lastSeenAt">,
  link: SessionIssueLink,
  window?: SessionIssueWindow | null,
): WindowDays {
  if (!window) return link.days;
  const oldest = issue.lastSeenAt - issue.windowDays * DAY_MS;
  return (
    WINDOW_DAY_OPTIONS.filter((days) => days >= link.days && days <= window.planDays).find(
      (days) => oldest >= window.now - days * DAY_MS,
    ) ?? link.days
  );
}

/** Said in the fix when its issue is older than the page can show: when it was last seen, and what the page shows. */
export function lastSeenNote(issue: Pick<SessionIssueInput, "lastSeenAt">, days: number): string {
  const day = new Date(issue.lastSeenAt).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
  return `Last seen on ${day}, earlier than the ${days} days Session issues shows on your plan.`;
}
