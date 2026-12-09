import type { ToolBaselines } from "./baselines";
import type { WindowFindings } from "./detect-window";
import { fingerprintError } from "./fingerprint";
import type { ProblemInstance, ProblemMetric, SessionTimeline } from "./types";

/**
 * A tool that never works: every call of it that finished in the window
 * failed. The traces prove the waste by themselves (no call of it did what it
 * was called for), so no comparison is needed to name it. Its errors, the
 * runs that stopped on it and its retries are the same thing seen from
 * elsewhere: where this issue is listed they are told with it
 * (`foldedIntoNeverWorks`). Pure.
 */

export const NEVER_WORKS = {
  /** Finished calls of the tool, all failed. */
  minCalls: 5,
  /** Sessions it failed in: one session's broken setup is not the tool's. */
  minSessions: 5,
} as const;

const DAY_MS = 86_400_000;

/** The kinds a tool that never works tells in its place. */
export const FOLDED_INTO_NEVER_WORKS = new Set<string>([
  "error_group",
  "error_burst",
  "ended_on_failure",
  "retry_while_failing",
]);

export function detectNeverWorks(
  timelines: readonly SessionTimeline[],
  baselines: ToolBaselines,
): WindowFindings {
  const broken = new Set(
    [...baselines.byTool]
      .filter(
        ([, stats]) =>
          stats.finished >= NEVER_WORKS.minCalls &&
          stats.failures === stats.finished &&
          stats.failedSessions >= NEVER_WORKS.minSessions,
      )
      .map(([toolId]) => toolId),
  );
  const instances: ProblemInstance[] = [];
  const facts = new Map<string, Record<string, ProblemMetric>>();
  if (broken.size === 0) return { instances, facts };
  const byTool = new Map<
    string,
    { failures: number; endedSessions: number; days: Set<number>; errors: Map<string, number> }
  >();
  for (const timeline of timelines) {
    const last = timeline.calls[timeline.calls.length - 1];
    const perTool = new Map<string, ProblemInstance & { eventIds: string[] }>();
    for (const call of timeline.calls) {
      if (!broken.has(call.toolId) || call.outcome !== "error") continue;
      const tally = byTool.get(call.toolId) ?? {
        failures: 0,
        endedSessions: 0,
        days: new Set<number>(),
        errors: new Map<string, number>(),
      };
      byTool.set(call.toolId, tally);
      tally.failures += 1;
      tally.days.add(Math.floor(call.at / DAY_MS));
      const key = fingerprintError(call.error).key;
      tally.errors.set(key, (tally.errors.get(key) ?? 0) + 1);
      const found = perTool.get(call.toolId);
      if (found) {
        found.calls += 1;
        found.toolMs += call.tookMs ?? 0;
        found.argsBytes += call.argsBytes ?? 0;
        found.endAt = Math.max(found.endAt, call.at);
        found.eventIds.push(call.eventId);
        continue;
      }
      perTool.set(call.toolId, {
        kind: "never_works",
        subjectKey: call.toolId,
        toolIds: [call.toolId],
        sessionId: timeline.sessionId,
        startAt: call.at,
        endAt: call.at,
        calls: 1,
        toolMs: call.tookMs ?? 0,
        argsBytes: call.argsBytes ?? 0,
        eventId: call.eventId,
        eventIds: [call.eventId],
        costUsd: null,
        tokens: 0,
        metrics: {},
      });
    }
    if (last && last.outcome === "error" && broken.has(last.toolId)) {
      const tally = byTool.get(last.toolId);
      if (tally) tally.endedSessions += 1;
    }
    instances.push(...perTool.values());
  }
  for (const [toolId, tally] of byTool) {
    const top = Math.max(0, ...tally.errors.values());
    facts.set(`never_works:${toolId}`, {
      failures: tally.failures,
      endedSessions: tally.endedSessions,
      failedDays: tally.days.size,
      errorMessages: tally.errors.size,
      topErrorShare: tally.failures > 0 ? Math.round((top / tally.failures) * 10_000) / 10_000 : 0,
      // Every failed call is waste: none of them did what it was called for.
      excessFailures: tally.failures,
    });
  }
  return { instances, facts };
}
