import { CAUSE_KINDS, type Cause, type DropReason, type Tally, type TestedCause } from "./contrast";
import type { IssueTier, Problem, ProblemMetric } from "./types";

/**
 * The words of an issue's cause (`causes.ts`), what was ruled out, and its
 * tier, for the Panel and the MCP read. Plain words, one sentence each, no
 * engine names. Pure.
 */

const pct = (tally: Tally): string => {
  const value = tally.runs > 0 ? (100 * tally.hit) / tally.runs : 0;
  return `${value >= 10 || value === 0 ? Math.round(value) : value.toFixed(1)}%`;
};
const count = (n: number): string => Math.round(n).toLocaleString("en-US");
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
const seconds = (ms: number): string => `${count(ms / 1_000)} s`;
const share = (value: number): string => `${Math.round(value * 100)}%`;

/** What the units of an issue are, and what having the issue is, in words. */
function unitsOf(problem: Pick<Problem, "kind" | "toolIds" | "metrics">): {
  noun: string;
  has: string;
  /** "before it" where a unit is one step, so a count of calls is of the calls before it. */
  step: boolean;
} {
  const tool = problem.toolIds[0] ?? "the tool";
  switch (problem.kind) {
    case "error_group":
      return { noun: `calls of ${tool}`, has: "fail with this error", step: true };
    case "ended_on_failure":
      return { noun: `sessions that call ${tool}`, has: "end on its failure", step: false };
    case "answer_truncated":
      return { noun: "answers", has: "are cut", step: true };
    case "context_growth":
      return { noun: "runs", has: "keep growing", step: false };
    case "run_no_answer":
      return { noun: "runs", has: "end without an answer", step: false };
    case "change_point":
      return {
        noun: `calls of ${tool} since the change`,
        has: problem.metrics.measure === "latency" ? "are slower than before" : "fail",
        step: true,
      };
    default:
      return { noun: "occurrences", has: "have the issue", step: false };
  }
}

/** A candidate in words: what the units that have it share. */
export function candidateWords(
  problem: Pick<Problem, "kind" | "toolIds" | "metrics">,
  candidate: Pick<Cause, "kind" | "toolId" | "calls" | "value">,
): string {
  const { step } = unitsOf(problem);
  const before = step ? " before it" : "";
  switch (candidate.kind) {
    case "calls":
      return `${count(candidate.calls ?? 0)} tool calls or more${before}`;
    case "tool":
      return step ? `a call of ${candidate.toolId} before it` : `a call of ${candidate.toolId}`;
    case "tool_calls":
      return `a call of ${candidate.toolId}, with ${count(candidate.calls ?? 0)} tool calls or more${before}`;
    case "tool_count":
      return `${candidate.toolId} called ${count(candidate.calls ?? 0)} times or more`;
    case "segment":
      return `running on ${candidate.value}`;
    case "model":
      return `the model ${candidate.value}`;
    case "release":
      return `release ${candidate.value}`;
    case "before":
      return `right after a call of ${candidate.toolId}`;
    case "input":
      return problem.kind === "answer_truncated"
        ? `an input of ${count(candidate.calls ?? 0)} tokens or more`
        : `arguments of ${count(candidate.calls ?? 0)} bytes or more`;
    case "tool_time":
      return `${seconds(candidate.calls ?? 0)} or more of tool time`;
    case "model_time":
      return `${seconds(candidate.calls ?? 0)} or more outside tool calls`;
  }
}

/** The cause, with both rates: "Release v2: 40% of 134 calls of write fail with this error, against 1% of the other 266." */
export function causeSentence(
  problem: Pick<Problem, "kind" | "toolIds" | "metrics">,
  cause: Cause,
): string {
  const { noun, has } = unitsOf(problem);
  return `${capital(candidateWords(problem, cause))}: ${pct(cause.with)} of ${count(cause.with.runs)} ${noun} ${has}, against ${pct(cause.without)} of the other ${count(cause.without.runs)}.`;
}

/** The control a fix stands on: "Without the model small: 0.5% of 400 answers are cut." */
export function withoutCauseSentence(
  problem: Pick<Problem, "kind" | "toolIds" | "metrics">,
  cause: Cause,
): string {
  const { noun, has } = unitsOf(problem);
  return `Without ${candidateWords(problem, cause)}: ${pct(cause.without)} of ${count(cause.without.runs)} ${noun} ${has}, against ${pct(cause.with)} of ${count(cause.with.runs)} with it.`;
}

const numberOf = (value: ProblemMetric | undefined): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const textOf = (value: ProblemMetric | undefined): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

/**
 * The cause as an issue's stored metrics keep it: the kinds added with causes
 * store theirs (`storedCause` in `causes.ts`), and "Ended without an answer"
 * stores its driver (`detect-run.ts`), or its cause of time where that
 * explains more. Null when the row keeps none.
 */
export function causeFromMetrics(
  kind: Problem["kind"],
  m: Readonly<Record<string, ProblemMetric>>,
): Cause | null {
  // "Ended without an answer" keeps its driver in its own facts; a cause of time is kept as the other kinds keep theirs.
  const driver = kind === "run_no_answer" && m.causeKind !== "tool_time";
  const causeKind = textOf(driver ? m.driverKind : m.causeKind);
  const hit = numberOf(driver ? m.driverHit : m.causeHit);
  const runs = numberOf(driver ? m.driverRuns : m.causeRuns);
  const otherHit = numberOf(driver ? m.otherHit : m.causeOtherHit);
  const otherRuns = numberOf(driver ? m.otherRuns : m.causeOtherRuns);
  if (!causeKind || hit === null || runs === null || otherHit === null || otherRuns === null)
    return null;
  if (!(CAUSE_KINDS as readonly string[]).includes(causeKind)) return null;
  return {
    kind: causeKind as Cause["kind"],
    toolId: textOf(driver ? m.driverTool : m.causeTool),
    calls: numberOf(driver ? m.driverCalls : m.causeCalls),
    value: driver ? null : textOf(m.causeValue),
    with: { hit, runs },
    without: { hit: otherHit, runs: otherRuns },
  };
}

/** The driver "Ended without an answer" keeps in its own facts, whatever cause is shown; null when it found none. */
export function driverFromMetrics(m: Readonly<Record<string, ProblemMetric>>): Cause | null {
  const { causeKind: _shown, ...own } = m;
  return causeFromMetrics("run_no_answer", own);
}

/** The tools a cause of time names: where the tool time of the runs with the issue goes, largest first. */
export function timeToolsOf(
  facts: Readonly<Record<string, ProblemMetric>> | undefined,
): { toolId: string; share: number; waits: boolean }[] {
  const out: { toolId: string; share: number; waits: boolean }[] = [];
  // In order: without the first there is no list, so a later tool never stands in for it.
  for (const key of ["causeTimeTool", "causeTimeTool2", "causeTimeTool3"]) {
    const toolId = textOf(facts?.[key]);
    const part = numberOf(facts?.[`${key}Share`]);
    if (!toolId || part === null) break;
    out.push({ toolId, share: part, waits: facts?.[`${key}Waits`] === true });
  }
  return out;
}

/** "In these runs the tool time goes to a (61%), b (20%) and c (8%)."; null when the cause names no tool. */
export function timeToolsSentence(
  facts: Readonly<Record<string, ProblemMetric>> | undefined,
  name: (toolId: string) => string = (toolId) => toolId,
): string | null {
  const tools = timeToolsOf(facts);
  if (tools.length === 0) return null;
  const words = tools.map(
    (tool) =>
      `${name(tool.toolId)} (${share(tool.share)}${tool.waits ? ", a wait for a person or a sub-agent" : ""})`,
  );
  const list =
    words.length === 1 ? words[0] : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
  return `In these runs the tool time goes to ${list}.`;
}

/**
 * Read with coverage: the second cause, of the runs the first leaves out, and
 * how many of the runs with the issue the two cover. Null without a second cause.
 */
export function secondCauseSentence(
  problem: Pick<Problem, "kind" | "toolIds" | "metrics">,
  facts: Readonly<Record<string, ProblemMetric>> | undefined,
): string | null {
  const kind = textOf(facts?.secondCauseKind);
  const hit = numberOf(facts?.secondCauseHit);
  const runs = numberOf(facts?.secondCauseRuns);
  const otherHit = numberOf(facts?.secondCauseOtherHit);
  const otherRuns = numberOf(facts?.secondCauseOtherRuns);
  if (!kind || !(CAUSE_KINDS as readonly string[]).includes(kind)) return null;
  if (hit === null || runs === null || otherHit === null || otherRuns === null) return null;
  const second: Cause = {
    kind: kind as Cause["kind"],
    toolId: textOf(facts?.secondCauseTool),
    calls: numberOf(facts?.secondCauseCalls),
    value: null,
    with: { hit, runs },
    without: { hit: otherHit, runs: otherRuns },
  };
  const first = numberOf(facts?.causeCovers);
  const all = numberOf(problem.metrics.noAnswerRuns) ?? numberOf(problem.metrics.occurrences);
  const covers =
    first !== null && all !== null && all > 0
      ? ` With the first cause, they cover ${count(Math.min(all, first + hit))} of ${count(all)}.`
      : "";
  return `Of the runs the first cause leaves out: ${causeSentence(problem, second)}${covers}`;
}

export const DROP_REASON_TEXT: Readonly<Record<DropReason, string>> = {
  too_few: "too few to tell",
  weak: "not much more often than without it",
  chance: "the gap is small enough to be chance",
  narrow: "behind too few of them",
  one_half: "seen in one half of the window only",
  other_day: "it started on another day than the change",
  beaten: "another cause explains more",
};

/** One candidate ruled out, in a line: "Running on codex: seen in one half of the window only." */
export function ruledOutSentence(
  problem: Pick<Problem, "kind" | "toolIds" | "metrics">,
  entry: TestedCause,
): string {
  return `${capital(candidateWords(problem, entry))}: ${DROP_REASON_TEXT[entry.dropped ?? "beaten"]}.`;
}

export const TIER_LABELS: Readonly<Record<IssueTier, string>> = {
  verified: "Verified",
  supported: "Supported",
  hypothesis: "Hypothesis",
};

/** What a tier means, for this issue. */
export function tierMeaning(tier: IssueTier, hasCause: boolean): string {
  switch (tier) {
    case "verified":
      return "Its fix was shipped and measured as working.";
    case "supported":
      return hasCause
        ? "The traces show it, and the cause holds in both halves of the window."
        : "The traces show it.";
    case "hypothesis":
      return "Read from the rule alone: no cause holds, so none is named and no fix is given.";
  }
}
