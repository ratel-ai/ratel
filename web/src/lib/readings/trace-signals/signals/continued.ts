/**
 * Runs the session went on from at once: the next run of the same session
 * started while this one ran, or right after it. An agent that steps aside for a
 * newer message ends its run early on purpose, and the next run does the work, so
 * such an end says nothing about the task. Task completion's `tool_pending`
 * (`outcomes/endings/tool-pending.ts`) and Agent health's issue of the same name
 * (`readings/trace-problems/detect-ending.ts`) both leave these runs out. Pure,
 * with no import, so the rules that run in the browser bundle can share it.
 */

/** One run of a session: ids and times. */
export interface SessionRun {
  runId: string;
  sessionId: string;
  /** Epoch ms. */
  at: number;
  endAt: number;
}

/** The next run starts at most this long after the end. */
export const CONTINUED_WITHIN_MS = 30_000;

export function continuedRuns(runs: readonly SessionRun[]): Set<string> {
  const bySession = new Map<string, SessionRun[]>();
  for (const run of runs) {
    const own = bySession.get(run.sessionId) ?? [];
    bySession.set(run.sessionId, own);
    own.push(run);
  }
  const out = new Set<string>();
  for (const own of bySession.values()) {
    own.sort((a, b) => a.at - b.at);
    own.forEach((run, i) => {
      const next = own.slice(i + 1).find((one) => one.at > run.at);
      if (next && next.at <= run.endAt + CONTINUED_WITHIN_MS) out.add(run.runId);
    });
  }
  return out;
}
