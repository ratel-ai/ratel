import { type LimitRun, timeLimitCuts } from "@/lib/readings/trace-problems/detect-run";
import type { EndingReader } from "@/lib/readings/trace-signals/outcomes/endings/types";
import type { FusionCause } from "@/lib/readings/trace-signals/outcomes/kinds";
import type { RunEndings } from "@/lib/readings/trace-signals/outcomes/run-queries";
import { answeredAtEnd } from "@/lib/readings/trace-signals/signals/cut-off";

/** A run of the window as the time-limit rule reads it; null without its span. */
function limitRunOf(traceId: string, run: RunEndings): LimitRun | null {
  if (!run.span) return null;
  const last = [...run.calls].sort((a, b) => a.at - b.at).at(-1);
  return {
    traceId,
    at: run.span.at,
    durationMs: run.span.durationMs,
    failed: run.failed,
    lastActiveAt: run.span.lastActiveAt,
    unanswered: last === undefined || ((last.outputTokens ?? 0) === 0 && !answeredAtEnd(run.calls)),
  };
}

/**
 * `time_limit_cut`: the run stopped at the same length as many others, far
 * over the usual run, while still working: a time limit ended it. Read by the
 * window rule Agent health's `time_limit_cut` uses (`timeLimitCuts`), with the
 * window's runs as its baseline: a window with too few runs reads nothing.
 */
export const timeLimitCut: EndingReader = {
  cause: "time_limit_cut",
  read: async (turns, context) => {
    const out = new Map<string, FusionCause>();
    const runs = [...context.runs].flatMap(([traceId, run]) => {
      const one = limitRunOf(traceId, run);
      return one ? [one] : [];
    });
    const found = timeLimitCuts(runs);
    if (found === null) return out;
    const cut = new Set(found.cut.map((run) => run.traceId));
    for (const turn of turns)
      if (turn.runId !== null && cut.has(turn.runId)) out.set(turn.turnId, "time_limit_cut");
    return out;
  },
};
