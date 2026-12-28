import type { PageTask } from "@/lib/views/traces/sentiment/page-model";
import { callsNeeded, type FixMeasured, measureFix, VERDICT_LABELS } from "./session-effect";

const DAY_MS = 86_400_000;

type CountedTask = Pick<PageTask, "taskId" | "sessionId" | "endedAt">;

/**
 * What a shipped tool changed: how often the agent refuses because it cannot
 * do it, among all tasks (a refused one has no result), in the `days` before it shipped and since, as every applied fix is
 * measured. Quiet weeks prove nothing: until enough tasks came that the
 * refusal would have shown again, it is too early to say. Pure.
 */
export function measureAbility(options: {
  /** The tasks from `days` before the shipment until now. */
  tasks: readonly CountedTask[];
  /** The ones the agent refused for lack of the ability. */
  refused: ReadonlySet<string>;
  shippedAt: Date;
  days: number;
  now: Date;
}): FixMeasured {
  const { shippedAt, days, now, refused } = options;
  const from = shippedAt.getTime() - days * DAY_MS;
  const tasks = options.tasks.filter((task) => task.endedAt.getTime() > from);
  const side = (own: readonly CountedTask[]) => {
    const refusals = own.filter((task) => refused.has(task.taskId));
    return {
      all: own.length,
      times: refusals.length,
      calls: refusals.length,
      sessions: new Set(refusals.map((task) => task.sessionId)).size,
    };
  };
  const before = side(tasks.filter((task) => task.endedAt < shippedAt));
  const since = side(tasks.filter((task) => task.endedAt >= shippedAt));
  const measured = measureFix(
    { ...before, windowDays: days },
    {
      ...since,
      days: (now.getTime() - shippedAt.getTime()) / DAY_MS,
      readAt: now.toISOString(),
    },
  );
  const needed = callsNeeded(before.all > 0 ? before.times / before.all : 0);
  if (measured.verdict === "early" || since.all >= needed) return measured;
  return {
    ...measured,
    verdict: "early",
    label: VERDICT_LABELS.early,
    sentence: `${measured.sentence} A verdict needs ${needed.toLocaleString("en-US")} tasks since, ${since.all.toLocaleString("en-US")} so far.`,
  };
}
