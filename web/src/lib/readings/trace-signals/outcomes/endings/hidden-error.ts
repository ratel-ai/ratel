import type { EndingReader } from "@/lib/readings/trace-signals/outcomes/endings/types";
import type { FusionCause } from "@/lib/readings/trace-signals/outcomes/kinds";
import { runEndsOnHiddenError } from "@/lib/readings/trace-signals/signals/hidden-error";

/**
 * `hidden_error`: the run's last effective tool call reported OK, its result
 * opens with an error, and the agent did not call the tool again at once
 * (`runEndsOnHiddenError`, the rule Agent health's `hidden_error` issue reads).
 *
 * Ledger steps do not carry `result_error`, so the calls come from ClickHouse
 * `trace_events` for the window's runs (`loadRunToolCalls`: ids and closed
 * values only). A run that failed is a failure the rules read already. Without
 * tool calls in the context it reads nothing.
 */
export const hiddenError: EndingReader = {
  cause: "hidden_error",
  read: async (turns, context) => {
    const out = new Map<string, FusionCause>();
    if (!context.toolCalls || !turns.some((turn) => turn.runId !== null)) return out;
    const calls = await context.toolCalls();
    for (const turn of turns) {
      if (turn.runId === null || context.runs.get(turn.runId)?.failed === true) continue;
      const run = calls.get(turn.runId);
      if (run && runEndsOnHiddenError(run) !== null) out.set(turn.turnId, "hidden_error");
    }
    return out;
  },
};
