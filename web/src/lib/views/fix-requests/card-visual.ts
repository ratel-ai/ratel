import type { EvalBadge } from "@/lib/views/eval-gate/types";
import type { CaseOutcome, CaseRef, FixTestResult } from "@/lib/views/fix-tests/domain/result";

/**
 * The face of a card that asks about one fix (RTL-2306), pure: its stage, a compact live metric
 * and the eval results, kept apart. The live metric is what happens in the agent's runs now (the
 * fix's failures over the last 7 days, or its issue's figure). The eval is the fix tested on a
 * set of cases: a sandbox test (prompt edits) or a simulation on past runs. "Ready to apply" only
 * when the stage is ready and no test failed a gate; otherwise the card says what needs attention.
 * The console and MCP read the same shape.
 */

/** The days of the live trend. */
export const LIVE_DAYS = 7;
/** The tick cells a card draws at most; the rest are counted. */
export const MAX_CELLS = 24;

export type FixCardTone = "ready" | "attention" | "progress" | "quiet";

export type FixCardCellState = "fixed" | "regressed" | "pass" | "fail" | "invalid";

/** What happens in the agent's runs now, apart from any eval. */
export type FixLiveMetric = {
  /** What is counted: "Failed runs like these", or the issue's title. */
  label: string;
  /** Where it comes from: "Live runs · 7 days". */
  caption: string;
  /** The figure: the window's total, or the issue's headline. */
  display: string;
  /** One point per UTC day, oldest first; null when the fix has no series (no trend drawn). */
  points: { day: string; value: number }[] | null;
};

/** The fix tested on a set of cases: passes before and after, and each case as a cell. */
export type FixEvalResult = {
  /** "Eval · Refunds", "Simulation · 24 past runs". */
  caption: string;
  before: number;
  after: number;
  total: number;
  /** Null when the source does not compare case by case (a simulation). */
  fixed: number | null;
  regressed: number | null;
  /** Regressed first, then fixed, passes, fails and invalid cases; empty for a simulation. */
  cells: { name: string; state: FixCardCellState }[];
  /** Cases past the cap, not drawn. */
  more: number;
};

export type FixCardVisual = {
  fixId: string;
  kindLabel: string;
  /** The first task the fix touches, for the header; null when it names none. */
  task: string | null;
  stage: { code: string; label: string; tone: FixCardTone };
  /** What a person must see to before the fix can be applied; empty when ready. */
  attention: string[];
  /** No eval has tested the fix, and none runs: a person can start a test. */
  untested?: true;
  live: FixLiveMetric | null;
  eval: FixEvalResult | null;
  /**
   * What the person hands to their coding agent, for a fix that Ratel does not apply (its card
   * asks no approval): the label of the copy and the prompt. Null for a fix that Ratel applies.
   */
  handoff: { label: string; text: string } | null;
};

/** The test as the card reads it (`FixTestView` has more). */
export type FixCardTest = Pick<FixTestResult, "state" | "passed" | "cases"> & {
  method: { evalName: string | null } | null;
  changed: { fixed: readonly CaseRef[]; regressed: readonly CaseRef[] };
};

export type FixCardInput = {
  fix: {
    id: string;
    kindLabel: string;
    subject: { tasks: readonly { label: string }[] };
    issues: readonly { title: string; figure: { display: string; caption: string } | null }[];
  };
  /** The fix's stage (`agents/fix-requests`); null when it could not be read. */
  stage: {
    stage: string;
    attention: readonly { text: string; code?: string }[];
    test: FixCardTest | null;
  } | null;
  /** The fix's eval gate badge (a simulation on past runs); null when none. */
  badge: EvalBadge | null;
  /** What a hand-off copies, for a fix that Ratel does not apply (`handoffOf`). */
  handoff?: { label: string; text: string } | null;
  /** When each live failure like the fix's happened; null when the fix kind has no live series. */
  failures: readonly Date[] | null;
  now: Date;
};

const STAGE: Record<string, { label: string; tone: FixCardTone }> = {
  drafted: { label: "Drafting", tone: "progress" },
  testing: { label: "Testing", tone: "progress" },
  revising: { label: "Revising", tone: "attention" },
  blocked: { label: "Needs attention", tone: "attention" },
  ready: { label: "Ready to apply", tone: "ready" },
  applying: { label: "Applying", tone: "progress" },
  handed_off: { label: "Handed off", tone: "quiet" },
  shipped: { label: "Shipped", tone: "quiet" },
  measuring: { label: "Measuring", tone: "progress" },
  archived: { label: "Archived", tone: "quiet" },
};

/** The attention items (`agents/fix-requests/stage.ts`) of a fix that no eval has tested. */
const UNTESTED: ReadonlySet<string> = new Set(["not_tested", "test_no_eval"]);

const CELL_ORDER: readonly FixCardCellState[] = ["regressed", "fixed", "pass", "fail", "invalid"];

const DAY_MS = 86_400_000;

export function fixCardVisual(input: FixCardInput): FixCardVisual {
  const { fix, stage } = input;
  return {
    fixId: fix.id,
    kindLabel: fix.kindLabel,
    task: fix.subject.tasks[0]?.label ?? null,
    stage: stageOf(stage),
    attention: stage?.attention.map((item) => item.text) ?? [],
    ...(stage?.attention.some(({ code }) => code !== undefined && UNTESTED.has(code))
      ? { untested: true as const }
      : {}),
    live: liveOf(input),
    eval: evalOf(stage?.test ?? null, input.badge),
    handoff: input.handoff ?? null,
  };
}

/** The live figure when it says something: a count of zero is no figure to lead with. */
export function liveShown({ live }: Pick<FixCardVisual, "live">): FixLiveMetric | null {
  return live?.points && !live.points.some(({ value }) => value > 0) ? null : live;
}

/** Counts per UTC day over the last `days` days, today included, oldest first. */
export function dailySeries(
  times: readonly Date[],
  now: Date,
  days: number,
): { day: string; value: number }[] {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const start = today - (days - 1) * DAY_MS;
  const counts = new Array<number>(days).fill(0);
  for (const time of times) {
    const at = time.getTime();
    if (at < start || at > now.getTime()) continue;
    const index = Math.floor((at - start) / DAY_MS);
    counts[index] = (counts[index] ?? 0) + 1;
  }
  return counts.map((value, i) => ({
    day: new Date(start + i * DAY_MS).toISOString().slice(0, 10),
    value,
  }));
}

function stageOf(stage: FixCardInput["stage"]): FixCardVisual["stage"] {
  const code = stage?.stage ?? "drafted";
  // A ready stage with a test that failed a gate is never "Ready to apply".
  const failedTest = stage?.test ? stage.test.state === "done" && !stage.test.passed : false;
  const shown = code === "ready" && failedTest ? "blocked" : code;
  return { code: shown, ...(STAGE[shown] ?? { label: shown, tone: "quiet" }) };
}

function liveOf(input: FixCardInput): FixLiveMetric | null {
  if (input.failures) {
    const points = dailySeries(input.failures, input.now, LIVE_DAYS);
    const total = points.reduce((sum, point) => sum + point.value, 0);
    return {
      label: "Failed runs like these",
      caption: `Live runs · ${LIVE_DAYS} days`,
      display: String(total),
      points,
    };
  }
  const issue = input.fix.issues.find((one) => one.figure !== null);
  if (!issue?.figure) return null;
  return {
    label: issue.title,
    caption: "Live runs",
    display: `${issue.figure.display} ${issue.figure.caption}`.trim(),
    points: null,
  };
}

function evalOf(test: FixCardTest | null, badge: EvalBadge | null): FixEvalResult | null {
  if (test?.state === "done" && test.cases.length > 0) {
    const cells = [...test.cases]
      .map((one) => ({ name: one.name, state: cellOf(one) }))
      .sort((a, b) => CELL_ORDER.indexOf(a.state) - CELL_ORDER.indexOf(b.state));
    return {
      caption: `Eval · ${test.method?.evalName ?? "sandbox test"}`,
      before: test.cases.filter((one) => one.before === "pass").length,
      after: test.cases.filter((one) => one.after === "pass").length,
      total: test.cases.length,
      fixed: test.changed.fixed.length,
      regressed: test.changed.regressed.length,
      cells: cells.slice(0, MAX_CELLS),
      more: Math.max(0, cells.length - MAX_CELLS),
    };
  }
  if (badge?.state === "done") {
    return {
      caption: `Simulation · ${badge.runs} past ${badge.runs === 1 ? "run" : "runs"}`,
      before: badge.before.passed,
      after: badge.after.passed,
      total: badge.after.total,
      fixed: null,
      regressed: null,
      cells: [],
      more: 0,
    };
  }
  return null;
}

function cellOf(one: CaseOutcome): FixCardCellState {
  if (one.change === "regressed") return "regressed";
  if (one.change === "fixed") return "fixed";
  if (one.after === "pass") return "pass";
  if (one.after === "fail") return "fail";
  return "invalid";
}
