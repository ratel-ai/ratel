import { turnsEndingOn } from "@/lib/readings/trace-signals/outcomes/endings/run-ending";
import {
  CANT_TELL,
  type EndingFound,
  type EndingReader,
} from "@/lib/readings/trace-signals/outcomes/endings/types";
import { answeredBeforeLimit } from "@/lib/readings/trace-signals/signals/cut-off";

/**
 * `answer_cut`: the run's last model call stopped at its output limit, so the
 * answer is cut (`stoppedAtLimit`). Where the run had written a whole answer
 * before that call, the limit may be a helper's: that is `CANT_TELL`.
 */
export const answerCut: EndingReader = {
  cause: "answer_cut",
  read: async (turns, context) => {
    const out = new Map<string, EndingFound>(turnsEndingOn("answer_cut", turns, context));
    for (const { turnId, runId } of turns) {
      const run = runId === null ? undefined : context.runs.get(runId);
      if (run && out.has(turnId) && answeredBeforeLimit(run.calls)) out.set(turnId, CANT_TELL);
    }
    return out;
  },
};
