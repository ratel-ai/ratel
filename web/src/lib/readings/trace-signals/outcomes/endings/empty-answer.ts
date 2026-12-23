import type { EndingReader } from "@/lib/readings/trace-signals/outcomes/endings/types";
import type { FusionCause } from "@/lib/readings/trace-signals/outcomes/kinds";
import { runEndedEmpty } from "@/lib/readings/trace-signals/signals/cut-off";

/**
 * `empty_answer`: the run's last model call ended its turn by itself and gave
 * no visible answer: 0 output tokens, or all of them spent on reasoning where
 * the run reports reasoning tokens (`runEndedEmpty`). A run that reports no
 * usage is never read, and a run with an error is a failure the rules already read.
 */
export const emptyAnswer: EndingReader = {
  cause: "empty_answer",
  read: async (turns, context) => {
    const out = new Map<string, FusionCause>();
    for (const turn of turns) {
      const run = turn.runId === null ? undefined : context.runs.get(turn.runId);
      if (run && !run.failed && runEndedEmpty(run.calls)) out.set(turn.turnId, "empty_answer");
    }
    return out;
  },
};
