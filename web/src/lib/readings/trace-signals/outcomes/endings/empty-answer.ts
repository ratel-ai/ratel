import {
  CANT_TELL,
  type EndingFound,
  type EndingReader,
} from "@/lib/readings/trace-signals/outcomes/endings/types";
import { runEndedEmpty } from "@/lib/readings/trace-signals/signals/cut-off";

/**
 * `empty_answer`: the run's last model call ended its turn by itself and gave
 * no visible answer: 0 output tokens, or all of them spent on reasoning where
 * the run reports reasoning tokens (`runEndedEmpty`). A run that reports no
 * usage is never read, and a run with an error is a failure the rules already read.
 * Where a reply was captured the count is wrong (some exports write 0 for no
 * usage), so the turn is `CANT_TELL`.
 */
export const emptyAnswer: EndingReader = {
  cause: "empty_answer",
  read: async (turns, context) => {
    const out = new Map<string, EndingFound>();
    for (const turn of turns) {
      const run = turn.runId === null ? undefined : context.runs.get(turn.runId);
      if (!run || run.failed || !runEndedEmpty(run.calls)) continue;
      const replied = (context.replies?.get(turn.turnId) ?? "").trim() !== "";
      out.set(turn.turnId, replied ? CANT_TELL : "empty_answer");
    }
    return out;
  },
};
