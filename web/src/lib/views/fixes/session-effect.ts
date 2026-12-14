import {
  parseTargetSpec,
  type TargetReading,
  type TargetSpec,
} from "@/lib/readings/trace-problems/target";
import { targetValue } from "./target-format";
import type { FixGain } from "./types";

/**
 * The effect of a session issue's fix, twice over.
 *
 * Expected, while the fix is open: what the issue wastes today (its failed or
 * extra calls, the arguments it sends again, the waiting, and tokens and spend
 * where model calls were sent),
 * every call counted once, as Session issues counts it. That is the most the
 * change can save: it says so.
 *
 * Measured, once a person marks the fix applied: how often the issue happened
 * before, and how often since, read by each later signal run over the events
 * after that moment. A verdict waits for a week of sessions. Pure.
 */

/** What an issue wastes, as the signal run stores it with the issue (`trace_session_issues.waste`). */
export interface StoredWaste {
  /** Its part of everything the listed issues waste, in [0, 1]. */
  share: number;
  /** Calls that went to waste: failed, repeated, or run again in a circle. */
  calls: number;
  /** Of those, calls that failed. */
  failedCalls: number;
  ms: number;
  bytes: number;
  /** Input and output tokens together. */
  tokens: number;
  /** Tokens come from the window's model calls; false, they are estimated from arguments and are not a saving to promise. */
  tokensMeasured: boolean;
  /** Model spend on the wasted calls; null when the window sent no priced model call. */
  usd: number | null;
}

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

/** A stored waste read back; null when it is missing or not of this shape. */
export function parseStoredWaste(value: unknown): StoredWaste | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (![raw.share, raw.calls, raw.failedCalls, raw.ms, raw.bytes, raw.tokens].every(finite))
    return null;
  return {
    share: Math.min(raw.share as number, 1),
    calls: raw.calls as number,
    failedCalls: raw.failedCalls as number,
    ms: raw.ms as number,
    bytes: raw.bytes as number,
    tokens: raw.tokens as number,
    tokensMeasured: raw.tokensMeasured === true,
    usd: finite(raw.usd) ? raw.usd : null,
  };
}

/** Said under an expected effect: it is a ceiling, not a promise. */
export const EXPECTED_EFFECT_NOTE = "at most, if the change ends the issue";

/**
 * What making the fix can save over the window: the issue's waste. Tokens and
 * spend only where they were measured from model calls; waiting only when
 * there is some. Null when the issue wastes nothing of its own (its calls are
 * counted under another issue, or it is only a place to look).
 */
export function sessionFixGain(
  waste: StoredWaste | null | undefined,
  windowDays: number,
): FixGain | null {
  if (!waste || !(windowDays > 0)) return null;
  const tokens = waste.tokensMeasured && waste.tokens > 0 ? waste.tokens : null;
  const usd = waste.usd !== null && waste.usd > 0 ? waste.usd : null;
  const ms = waste.ms >= 1_000 ? waste.ms : null;
  if (waste.calls <= 0 && waste.bytes < 1_000 && tokens === null && usd === null && ms === null)
    return null;
  return {
    windowDays,
    roundTrips: 0,
    calls: waste.calls,
    tokens,
    usd,
    ms,
    ...(waste.calls > 0 || waste.bytes >= 1_000
      ? { wasted: { calls: waste.calls, failed: waste.failedCalls > 0, bytes: waste.bytes } }
      : {}),
  };
}

/** The issue's figures the moment its fix was marked applied (`trace_session_issues.fix_baseline`). */
export interface FixBaseline {
  /** How many times it happened over the window (the page's Times). */
  times: number;
  calls: number;
  sessions: number;
  /** The days those figures cover: since the issue was first seen, at most the window the run read. */
  windowDays: number;
  /** The fix's own number the moment it was applied (`lib/trace-problems/evidence.ts`): what it was, what it should come to, and how to read it again. Absent on fixes applied before it was kept, and for a count. */
  target?: FixTarget;
}

/** A fix's target as kept with its baseline. */
export interface FixTarget {
  measure: string;
  now: number;
  goal: number;
  unit: "share" | "ms" | "count";
  spec: TargetSpec;
}

/** The issue's figures over the events since its fix was marked applied (`trace_session_issues.fix_after`). */
export interface FixAfter {
  times: number;
  calls: number;
  sessions: number;
  /** Days of events read since it was applied. */
  days: number;
  /** ISO time of the reading. */
  readAt: string;
  /** The target's number over the events since applied, and the calls it was read from; absent without a kept target, null when no such call has come yet. */
  target?: TargetReading | null;
}

export function parseFixBaseline(value: unknown): FixBaseline | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (
    ![raw.times, raw.calls, raw.sessions, raw.windowDays].every(finite) ||
    !((raw.windowDays as number) > 0)
  )
    return null;
  const target = parseFixTarget(raw.target);
  return {
    times: raw.times as number,
    calls: raw.calls as number,
    sessions: raw.sessions as number,
    windowDays: raw.windowDays as number,
    ...(target ? { target } : {}),
  };
}

function parseFixTarget(value: unknown): FixTarget | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const spec = parseTargetSpec(raw.spec);
  if (
    !spec ||
    typeof raw.measure !== "string" ||
    ![raw.now, raw.goal].every(finite) ||
    !(raw.unit === "share" || raw.unit === "ms" || raw.unit === "count")
  )
    return null;
  return {
    measure: raw.measure,
    now: raw.now as number,
    goal: raw.goal as number,
    unit: raw.unit,
    spec,
  };
}

export function parseFixAfter(value: unknown): FixAfter | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (
    ![raw.times, raw.calls, raw.sessions, raw.days].every(finite) ||
    typeof raw.readAt !== "string"
  )
    return null;
  const reading =
    raw.target && typeof raw.target === "object" ? (raw.target as Record<string, unknown>) : null;
  const target =
    reading && [reading.value, reading.base].every(finite)
      ? { value: reading.value as number, base: reading.base as number }
      : raw.target === null
        ? null
        : undefined;
  return {
    times: raw.times as number,
    calls: raw.calls as number,
    sessions: raw.sessions as number,
    days: raw.days as number,
    readAt: raw.readAt,
    ...(target === undefined ? {} : { target }),
  };
}

/** Days of sessions after the change before a verdict is said. */
export const MEASURE_MIN_DAYS = 7;
/** Since applied it happens at most this part as often as before: the fix is working. */
export const WORKING_BELOW = 0.25;
/** At most this part as often: better, and still happening. */
export const BETTER_BELOW = 0.75;

/** Since applied it happens at least this many times as often as before: worse. */
export const WORSE_ABOVE = 1.5;
/** A fix with a target is read once this many calls it applies to have come. */
export const MEASURE_MIN_CALLS = 10;
/**
 * With proven fixes, a target that is a share is read once enough calls have
 * come that, had the fix done nothing, the issue would have shown at least
 * once with this much certainty left: the smallest n with (1 − p0)^n at or
 * under it, p0 the share before the fix.
 */
export const MEASURE_MISS_CHANCE = 0.05;
/** ...and never more calls than this, however rare the issue was. */
export const MEASURE_MAX_CALLS = 1_000;

/** The calls a target that is a share needs before a verdict: never fewer than {@link MEASURE_MIN_CALLS}. */
export function callsNeeded(before: number): number {
  if (!(before > 0 && before < 1)) return MEASURE_MIN_CALLS;
  const n = Math.ceil(Math.log(MEASURE_MISS_CHANCE) / Math.log(1 - before));
  return Math.min(MEASURE_MAX_CALLS, Math.max(MEASURE_MIN_CALLS, n));
}

export interface MeasureOptions {
  /** Proven fixes: a target that is a share waits for {@link callsNeeded} calls. Off, 10 calls, as before. */
  sampleSize?: boolean;
}
/** With no change after this many days, the change is one to undo. */
export const UNDO_AFTER_DAYS = 14;
/** The part of the way from before to the target a fix has to cover to have reached it, to be better, and (the other way) to be worse. */
export const TARGET_REACHED = 0.9;
export const TARGET_BETTER = 0.25;

export type FixVerdict = "working" | "better" | "same" | "worse" | "early";

/** A fix marked applied, measured: before, since, and what that says. */
export interface FixMeasured {
  verdict: FixVerdict;
  /** "Working", "Better, still happening", "Still happening", "Too early to say". */
  label: string;
  /** Before and since, in numbers, and for an early one what it waits for. */
  sentence: string;
  before: { times: number; days: number; perWeek: number } | null;
  /** Null until a signal run has read events after the change. */
  since: { times: number; days: number; perWeek: number } | null;
  /** Set for a fix with a kept target: its number before, since and where it should come to, as said on the page. */
  target?: { measure: string; before: string; since: string | null; goal: string };
  /** No change long enough that the change is one to undo. */
  undo?: boolean;
  /** With proven fixes, on a target that is a share: the calls a verdict needs, and how many have come. */
  calls?: { needed: number; since: number };
}

export const VERDICT_LABELS: Readonly<Record<FixVerdict, string>> = {
  working: "Working",
  better: "Better, still happening",
  same: "Still happening",
  worse: "Happening more",
  early: "Too early to say",
};

/** What a fix with a target says: whether its own number came to where it should. */
export const TARGET_VERDICT_LABELS: Readonly<Record<FixVerdict, string>> = {
  working: "Reached its target",
  better: "Better, not at its target yet",
  same: "No change",
  worse: "Worse than before",
  early: "Too early to say",
};

const perWeek = (times: number, days: number): number => (days > 0 ? (times / days) * 7 : 0);
const count = (n: number): string => Math.round(n).toLocaleString("en-US");
const times = (n: number): string => `${count(n)} ${Math.round(n) === 1 ? "time" : "times"}`;
const days = (n: number): string =>
  `${count(Math.max(n, 1))} ${Math.round(Math.max(n, 1)) === 1 ? "day" : "days"}`;
/** A weekly rate in a few characters: one decimal under ten, "under 1" for a rate that is not zero. */
export function weekly(rate: number): string {
  if (rate <= 0) return "0";
  if (rate < 1) return "under 1";
  return rate < 10 ? (Math.round(rate * 10) / 10).toLocaleString("en-US") : count(rate);
}

/**
 * A fix with a kept target, read on that target: the same number over the
 * events since it was applied. How far it came of the way from what it was to
 * where it should be decides the verdict; every target is a number that should
 * fall. Too early until enough days and enough calls it applies to have come.
 */
function measureTargetFix(
  target: FixTarget,
  after: FixAfter | null,
  before: FixMeasured["before"],
  since: FixMeasured["since"],
  options: MeasureOptions,
): FixMeasured {
  const sized = options.sampleSize === true && target.unit === "share";
  const needed = sized ? callsNeeded(target.now) : MEASURE_MIN_CALLS;
  const said = (value: number) => targetValue(value, target.unit);
  const reading = after?.target ?? null;
  const shown = {
    measure: target.measure,
    before: said(target.now),
    since: reading ? said(reading.value) : null,
    goal: said(target.goal),
  };
  const beforeText = `${target.measure}: ${said(target.now)} before, to come to ${said(target.goal)}.`;
  const early = (why: string): FixMeasured => ({
    verdict: "early",
    label: TARGET_VERDICT_LABELS.early,
    sentence: `${beforeText} ${why}`,
    before,
    since,
    target: shown,
  });
  if (!after) return early("No reading since it was applied yet.");
  if (!reading) return early(`Since applied, ${days(after.days)}: no call it applies to yet.`);
  const sinceText = `Since applied, ${days(after.days)}: ${said(reading.value)} over ${count(reading.base)} ${reading.base === 1 ? "call" : "calls"}.`;
  if (after.days < MEASURE_MIN_DAYS || reading.base < needed) {
    if (!sized)
      return early(
        `${sinceText} A verdict needs ${MEASURE_MIN_DAYS} days and ${MEASURE_MIN_CALLS} calls.`,
      );
    return {
      ...early(
        `${sinceText} A verdict needs ${MEASURE_MIN_DAYS} days and ${count(needed)} calls, ${count(reading.base)} so far: fewer could miss an issue that happened in ${said(target.now)} of them.`,
      ),
      calls: { needed, since: reading.base },
    };
  }
  const way = target.now - target.goal;
  const progress =
    way > 0
      ? (target.now - reading.value) / way
      : reading.value <= target.goal
        ? 1
        : reading.value > target.now
          ? -1
          : 0;
  const verdict: FixVerdict =
    progress >= TARGET_REACHED
      ? "working"
      : progress >= TARGET_BETTER
        ? "better"
        : progress <= -TARGET_BETTER
          ? "worse"
          : "same";
  const undo = (verdict === "same" && after.days >= UNDO_AFTER_DAYS) || verdict === "worse";
  const advice =
    verdict === "worse"
      ? " Undo the change: the number rose after it."
      : undo
        ? ` No change after ${days(after.days)}: undo the change, it is not what moves this number.`
        : "";
  return {
    verdict,
    label: TARGET_VERDICT_LABELS[verdict],
    sentence: `${beforeText} ${sinceText}${advice}`,
    before,
    since,
    target: shown,
    ...(undo ? { undo: true } : {}),
    ...(sized ? { calls: { needed, since: reading.base } } : {}),
  };
}

/** Before and since for one applied fix, and the verdict when enough days of events have been read. */
export function measureFix(
  baseline: FixBaseline | null,
  after: FixAfter | null,
  options: MeasureOptions = {},
): FixMeasured {
  const before = baseline
    ? {
        times: baseline.times,
        days: baseline.windowDays,
        perWeek: perWeek(baseline.times, baseline.windowDays),
      }
    : null;
  const since = after
    ? { times: after.times, days: after.days, perWeek: perWeek(after.times, after.days) }
    : null;
  if (baseline?.target) return measureTargetFix(baseline.target, after, before, since, options);
  const beforeText = before
    ? `Before: ${times(before.times)} in ${days(before.days)} (${weekly(before.perWeek)} a week).`
    : "No count from before it was applied.";
  if (!since)
    return {
      verdict: "early",
      label: VERDICT_LABELS.early,
      sentence: `${beforeText} No reading since it was applied yet.`,
      before,
      since,
    };
  const sinceText = `Since applied, ${days(since.days)}: ${times(since.times)} (${weekly(since.perWeek)} a week).`;
  if (!before || since.days < MEASURE_MIN_DAYS) {
    const wait =
      since.days < MEASURE_MIN_DAYS ? ` A verdict needs ${MEASURE_MIN_DAYS} days of sessions.` : "";
    return {
      verdict: "early",
      label: VERDICT_LABELS.early,
      sentence: `${beforeText} ${sinceText}${wait}`,
      before,
      since,
    };
  }
  const ratio = before.perWeek > 0 ? since.perWeek / before.perWeek : since.times > 0 ? 1 : 0;
  const verdict: FixVerdict =
    ratio <= WORKING_BELOW
      ? "working"
      : ratio <= BETTER_BELOW
        ? "better"
        : ratio >= WORSE_ABOVE
          ? "worse"
          : "same";
  return {
    verdict,
    label: VERDICT_LABELS[verdict],
    sentence: `${beforeText} ${sinceText}`,
    before,
    since,
  };
}
