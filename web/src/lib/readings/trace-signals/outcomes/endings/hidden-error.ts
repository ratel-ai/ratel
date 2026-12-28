import { actionClassOf } from "@/lib/readings/trace-signals/hallucinations/action-class";
import { CANT_TELL, type EndingReader } from "@/lib/readings/trace-signals/outcomes/endings/types";
import {
  isHiddenError,
  type RunToolCall,
  runEndsOnHiddenError,
} from "@/lib/readings/trace-signals/signals/hidden-error";

/** A tool whose name says it changes something: create, change or remove. */
const acts = (toolId: string): boolean => {
  const actionClass = actionClassOf(toolId);
  return actionClass !== null && actionClass !== "read";
};

/**
 * Whether a hidden error leaves the run's work in doubt: a tool that changes
 * something ended on one, or the run's last call of all did. A lookup or a
 * command that printed an error (`grep` on a missing file, a result over the
 * size limit) and that other calls followed is how an agent works.
 */
export function hiddenErrorInDoubt(calls: readonly RunToolCall[]): boolean {
  const last = calls.at(-1);
  if (last && isHiddenError(last)) return true;
  return runEndsOnHiddenError(calls.filter((call) => acts(call.toolId))) !== null;
}

/**
 * `hidden_error`: a tool's last call in the run reported OK, and its result
 * opens with an error (`signals/hidden-error.ts`, the rule Agent health's
 * `hidden_error` issue reads). The issue shows every such call; the task is
 * read only where the work is in doubt (`hiddenErrorInDoubt`), and then it is
 * `CANT_TELL`: on real traffic no run with a hidden error had clearly failed,
 * so it does not fail a turn until a rule passes the bar of `outcomes/bench/`.
 *
 * Ledger steps do not carry `result_error`, so the calls come from ClickHouse
 * `trace_events` for the window's runs (`loadRunToolCalls`: ids and closed
 * values only). A run that failed is a failure the rules read already. Without
 * tool calls in the context it reads nothing.
 */
export const hiddenError: EndingReader = {
  cause: "hidden_error",
  read: async (turns, context) => {
    const out = new Map<string, typeof CANT_TELL>();
    if (!context.toolCalls || !turns.some((turn) => turn.runId !== null)) return out;
    const calls = await context.toolCalls();
    for (const turn of turns) {
      if (turn.runId === null || context.runs.get(turn.runId)?.failed === true) continue;
      const run = calls.get(turn.runId);
      if (run && hiddenErrorInDoubt(run)) out.set(turn.turnId, CANT_TELL);
    }
    return out;
  },
};
