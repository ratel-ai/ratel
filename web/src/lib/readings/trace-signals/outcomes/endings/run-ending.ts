import type {
  EndingContext,
  EndingTurn,
} from "@/lib/readings/trace-signals/outcomes/endings/types";
import type { FusionCause } from "@/lib/readings/trace-signals/outcomes/kinds";
import { runEnding } from "@/lib/readings/trace-signals/signals/cut-off";

/**
 * The turns whose run ended on `cause` by its model calls (`runEnding`). A
 * run with an error is a failure the rules already read: it is none of them.
 */
export function turnsEndingOn(
  cause: NonNullable<ReturnType<typeof runEnding>>,
  turns: readonly EndingTurn[],
  context: EndingContext,
): Map<string, FusionCause> {
  const out = new Map<string, FusionCause>();
  if (context.endingsRead === null) return out;
  for (const turn of turns) {
    const run = turn.runId === null ? undefined : context.runs.get(turn.runId);
    if (run && !run.failed && runEnding(run.calls, context.endingsRead) === cause)
      out.set(turn.turnId, cause);
  }
  return out;
}
