import {
  addBuckets,
  type DayBucket,
  emptyBucket,
} from "@/lib/readings/trace-signals/signals/project-metrics";

/**
 * Agent health reads the runs that call no tool: the Completed tile and the Health score's "runs
 * end well" count them beside the runs with tool calls, a project with no tool call at all reads
 * its failed and its slow steps in place of the empty tool figures, and no surface asks it for
 * tool spans.
 *
 * A signal run stores the counts (`DayBucket.toolless`). Every reader takes its days through
 * {@link dailyFor}: the page model (the page, the public link, the PDF, the Overview,
 * `get_agent_health`) and the score the signal run stores.
 */

/**
 * A reading's days as a reader may see them: without the runs that call no tool when the project
 * also sends SDK events. There the SDK's turn has the run's tool calls, and the run span of the
 * same run, in a turn of its own, would count it twice.
 */
export function dailyFor(daily: readonly DayBucket[]): DayBucket[] {
  const sendsSdkEvents = daily.some((day) => day.mix.declared + day.mix.inferred > 0);
  return sendsSdkEvents ? daily.map(({ toolless: _toolless, ...day }) => day) : [...daily];
}

/**
 * Whether a reading holds runs and no tool call at all, over every day it stored: one tool call,
 * or one search, and the project keeps its tool figures. Takes the days of {@link dailyFor}.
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
