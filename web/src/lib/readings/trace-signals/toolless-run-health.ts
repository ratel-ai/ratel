import type { FlagSubject } from "@/lib/contracts/feature-flags";
import { type FeatureFlagDeps, featureEnabled } from "@/lib/platform/experimental-features";
import {
  addBuckets,
  type DayBucket,
  emptyBucket,
} from "@/lib/readings/trace-signals/signals/project-metrics";

/**
 * `toollessRunHealth`: Agent health reads the runs that call no tool. On, the Completed tile and
 * the Health score's "runs end well" count them beside the runs with tool calls, a project with no
 * tool call at all reads its failed and its slow steps in place of the empty tool figures, and no
 * surface asks it for tool spans. Off, everything reads as before.
 *
 * A signal run stores the counts (`DayBucket.toolless`) with the switch on or off, so both
 * definitions can be compared on the same reading and a change of the switch needs no new one.
 * Every reader takes its days through {@link dailyFor}: the page model (the page, the public link,
 * the PDF, the Overview, `get_agent_health`) and the score the signal run stores.
 *
 * A core switch (ADR-0004), off by default. Such a run makes a turn only with `toolRunInsights` on.
 */
export const TOOLLESS_RUN_HEALTH_FLAG = "toollessRunHealth" as const;

/** Whether Agent health reads runs with no tool call for this subject. Never throws: a failed decision is off. */
export function toollessRunHealthOn(
  subject: FlagSubject,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  return featureEnabled(TOOLLESS_RUN_HEALTH_FLAG, subject, deps);
}

/**
 * A reading's days as a reader may see them: without the runs that call no tool with the switch
 * off, or when the project also sends SDK events. There the SDK's turn has the run's tool calls,
 * and the run span of the same run, in a turn of its own, would count it twice.
 */
export function dailyFor(daily: readonly DayBucket[], on: boolean): DayBucket[] {
  const sendsSdkEvents = daily.some((day) => day.mix.declared + day.mix.inferred > 0);
  return on && !sendsSdkEvents ? [...daily] : daily.map(({ toolless: _toolless, ...day }) => day);
}

/**
 * Whether a reading holds runs and no tool call at all, over every day it stored: one tool call,
 * or one search, and the project keeps its tool figures. Takes the days of {@link dailyFor}, so
 * it is false with the switch off.
 */
export function callsNoTool(daily: readonly DayBucket[]): boolean {
  const all = daily.reduce(addBuckets, emptyBucket(""));
  return (
    (all.toolless?.runs ?? 0) > 0 &&
    (all.otel?.calls ?? 0) === 0 &&
    all.shaped === 0 &&
    all.searches === 0
  );
}
