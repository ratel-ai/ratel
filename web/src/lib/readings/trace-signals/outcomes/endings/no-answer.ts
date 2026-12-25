import { turnsEndingOn } from "@/lib/readings/trace-signals/outcomes/endings/run-ending";
import { CANT_TELL, type EndingReader } from "@/lib/readings/trace-signals/outcomes/endings/types";
import type { FusionCause } from "@/lib/readings/trace-signals/outcomes/kinds";
import { endingUnreported } from "@/lib/readings/trace-signals/signals/cut-off";

/**
 * `no_answer`: the run ended without an answer, its last model call cut off
 * (`runEndedWithoutAnswer`). A run that does not say how it ended may have
 * answered (`endingUnreported`): it is `CANT_TELL`, as Agent health's issue
 * counts it apart, so its task is `unknown` and never fails.
 */
export const noAnswer: EndingReader = {
  cause: "no_answer",
  read: async (turns, context) => {
    const out = new Map<string, FusionCause | typeof CANT_TELL>(
      turnsEndingOn("no_answer", turns, context),
    );
    const { endingsRead } = context;
    if (endingsRead === null) return out;
    for (const { turnId, runId } of turns) {
      const run = runId === null ? undefined : context.runs.get(runId);
      if (run && !run.failed && endingUnreported(run.calls, endingsRead))
        out.set(turnId, CANT_TELL);
    }
    return out;
  },
};
