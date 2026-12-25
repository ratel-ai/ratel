import type { TaskColorSlot } from "@ratel/design-system/task-colors";
import type { FixFilters } from "@/lib/views/fixes/href";
import { FIX_KIND_LABELS, FIX_KINDS, type FixKind } from "@/lib/views/fixes/kinds";
import { fixSavingsText, type SavingsPeriod } from "@/lib/views/fixes/period";
import type { EvidenceStrength, Fix, FixSubject } from "@/lib/views/fixes/types";
import type { SuggestionEffect } from "@/lib/views/quality/suggestions";

/**
 * Fixes as a review queue: the open fixes split by whether a test on past
 * runs measured them, and each row's readings (the problem, the measured
 * effect, the evidence and what the fix touches). Pure: the page reads it.
 */

/** The problem in one number and the few words that say what it counts. */
export interface ProblemFigure {
  display: string;
  caption: string;
}

/** What a test measured: the savings over the period, else a replay of past searches. */
export type MeasuredEffect =
  | { kind: "savings"; text: string }
  | { kind: "replay"; delta: string; direction: SuggestionEffect["direction"] };

/** One pin under a row's title; a click filters the list by it. */
export interface RowPin {
  param: "tool" | "task" | "topic";
  id: string;
  label: string;
  /** A task's color slot; null for a neutral task, and absent on a tool or an intent. */
  color?: TaskColorSlot | null;
}

export interface FilterOption {
  value: string;
  label: string;
}

/** Pins a row shows before "+N". */
const ROW_PINS = 2;

const EVIDENCE_CELLS: Readonly<Record<EvidenceStrength, number>> = {
  early: 1,
  solid: 2,
  strong: 3,
};

/** The open fixes in two lists, each in its given order: the ones a test measured, then the rest. */
export function splitByTest<T extends Pick<Fix, "source" | "detail" | "gain">>(
  fixes: readonly T[],
): { tested: T[]; untested: T[] } {
  const tested: T[] = [];
  const untested: T[] = [];
  for (const fix of fixes) (isTested(fix) ? tested : untested).push(fix);
  return { tested, untested };
}

/**
 * Whether a test on past runs measured the fix: a replay of past searches, or tokens, cost or
 * waiting saved over a known window. Not the period's rounding: a fix is tested in every period
 * or in none. A session issue's gain is the most the change could save (if it ends the issue), a
 * bound and not a measurement, so its fix is not tested.
 */
export function isTested(fix: Pick<Fix, "source" | "detail" | "gain">): boolean {
  if (replayOf(fix)) return true;
  const gain = fix.source === "session" ? null : fix.gain;
  return (
    gain !== null &&
    gain.windowDays !== null &&
    gain.windowDays > 0 &&
    (gain.tokens !== null || gain.usd !== null || gain.ms !== null)
  );
}

/** What the test measured over the period; null when the fix is not tested. */
export function measuredEffect(
  fix: Pick<Fix, "source" | "detail" | "gain">,
  period: SavingsPeriod = "month",
): MeasuredEffect | null {
  if (!isTested(fix)) return null;
  const text = fix.source === "session" ? null : fixSavingsText(fix.gain, period);
  if (text) return { kind: "savings", text };
  const replay = replayOf(fix);
  return replay ? { kind: "replay", delta: replay.delta, direction: replay.direction } : null;
}

/**
 * How big the problem is today: an unused tool's silent days, else the figure
 * Agent health shows for the issue the fix resolves, else what the source
 * counted (missed searches, times seen). Null when nothing was counted.
 */
export function problemFigure(
  fix: Pick<Fix, "kind" | "issues" | "detail" | "evidence">,
): ProblemFigure | null {
  const evidence = fix.evidence?.detail ?? "";
  // "Not called in 90 days" says more about an unused tool than how many turns it is in.
  const silent = fix.kind === "retire" ? /^Not called in ([\d,]+) days?/.exec(evidence) : null;
  // The data says only that it was not called in the window, not that it never was.
  if (silent) return { display: `${silent[1]} days`, caption: "Not called" };
  const issue = fix.issues.find((entry) => entry.figure !== null);
  if (issue?.figure) return { display: issue.figure.display, caption: issue.title };
  if (fix.detail.source === "rewrite" && fix.detail.row.missed > 0) {
    const missed = fix.detail.row.missed;
    return {
      display: missed.toLocaleString("en-US"),
      caption: missed === 1 ? "Search missed it" : "Searches missed it",
    };
  }
  if (fix.detail.source === "hallucination") {
    const { occurrences } = fix.detail;
    return {
      display: occurrences.toLocaleString("en-US"),
      caption: occurrences === 1 ? "Hallucination" : "Hallucinations",
    };
  }
  const seen = /^Seen ([\d,]+) times?/.exec(evidence);
  if (seen?.[1]) {
    return {
      display: seen[1],
      caption: fix.detail.source === "intent" ? "Asks with no skill" : "Times seen",
    };
  }
  return null;
}

/** The evidence as filled cells of three: more cells, more times seen. Zero without evidence. */
export function evidenceCells(strength: EvidenceStrength | null): number {
  return strength ? EVIDENCE_CELLS[strength] : 0;
}

/** A title cut at the tool names it carries; the longest name first, so one inside another stays whole. */
export function titleParts(
  title: string,
  names: readonly string[],
): { text: string; tool: boolean }[] {
  const known = [...new Set(names)].filter(Boolean).sort((a, b) => b.length - a.length);
  if (known.length === 0) return [{ text: title, tool: false }];
  // A whole name only: `get_project` is not the start of `get_project_info`.
  const pattern = new RegExp(`(?<![\\w-])(${known.map(escapeRegExp).join("|")})(?![\\w-])`);
  return title
    .split(pattern)
    .filter(Boolean)
    .map((text) => ({ text, tool: known.includes(text) }));
}

/**
 * The pins under a row's title, one line: the tools the title does not name
 * (many of them read as their first task), then a task when there is room.
 * When the title names every tool, the tasks (each one a chain of steps) and
 * the intents say where the fix applies. The rest are counted as "+N".
 */
export function rowSubject(subject: FixSubject, title: string): { pins: RowPin[]; more: number } {
  const named = new Set(
    titleParts(
      title,
      subject.tools.map((tool) => tool.label),
    )
      .filter((part) => part.tool)
      .map((part) => part.text),
  );
  const tools = subject.tools
    .filter((tool) => !named.has(tool.label))
    .map((tool): RowPin => ({ param: "tool", id: tool.id, label: tool.label }));
  const tasks = subject.tasks.map(
    (task): RowPin => ({ param: "task", id: task.id, label: task.label, color: task.color }),
  );
  const intents = subject.topics.map(
    (topic): RowPin => ({ param: "topic", id: topic.id, label: topic.label }),
  );
  if (tools.length === 0) {
    const context = [...tasks, ...intents];
    return { pins: context.slice(0, ROW_PINS), more: Math.max(0, context.length - ROW_PINS) };
  }
  // A long chain of steps is one task: its pin says more than three tool names cut short.
  if (tools.length > ROW_PINS && tasks[0]) return { pins: [tasks[0]], more: 0 };
  const shown = tools.slice(0, ROW_PINS);
  if (shown.length < ROW_PINS && tasks[0]) shown.push(tasks[0]);
  return { pins: shown, more: Math.max(0, tools.length - ROW_PINS) };
}

/**
 * The filter menus' options from the fixes: the kinds present, in the product's
 * order, and the tasks and tools by name. A task or tool picked in the URL that
 * no fix has any more stays an option, so its menu still shows the pick.
 */
export function filterOptions(
  fixes: readonly Pick<Fix, "kind" | "subject">[],
  filters: Pick<FixFilters, "kind" | "task" | "tool">,
): {
  kinds: FilterOption[];
  tasks: FilterOption[];
  tools: FilterOption[];
  intents: Map<string, string>;
} {
  const tasks = new Map<string, string>();
  const tools = new Map<string, string>();
  const intents = new Map<string, string>();
  for (const fix of fixes) {
    for (const task of fix.subject.tasks) tasks.set(task.id, task.label);
    for (const tool of fix.subject.tools) tools.set(tool.id, tool.label);
    for (const topic of fix.subject.topics) intents.set(topic.id, topic.label);
  }
  if (filters.task && !tasks.has(filters.task)) tasks.set(filters.task, filters.task);
  if (filters.tool && !tools.has(filters.tool)) tools.set(filters.tool, filters.tool);
  const kinds = FIX_KINDS.filter(
    (kind) => kind === filters.kind || fixes.some((fix) => fix.kind === kind),
  ).map((kind: FixKind) => ({ value: kind, label: FIX_KIND_LABELS[kind] }));
  return { kinds, tasks: byLabel(tasks), tools: byLabel(tools), intents };
}

function replayOf(fix: Pick<Fix, "detail">): SuggestionEffect | null {
  return fix.detail.source === "rewrite" ? fix.detail.row.effect : null;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function byLabel(options: ReadonlyMap<string, string>): FilterOption[] {
  return [...options]
    .sort((a, b) => a[1].localeCompare(b[1]))
    .map(([value, label]) => ({ value, label }));
}
