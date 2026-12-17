import type { EndingReader } from "@/lib/readings/trace-signals/outcomes/endings/types";
import type { FusionCause } from "@/lib/readings/trace-signals/outcomes/kinds";
import { runEndedOnPendingTool } from "@/lib/readings/trace-signals/signals/cut-off";

/**
 * `tool_pending`: the run's last model call asked for a tool and no tool call
 * of the run started after it (`runEndedOnPendingTool`): a step cap, a crash
 * or a restart ended the run. A run that failed is a failure the rules read
 * already.
 *
 * Read only where the window's runs export tool calls (some run has one):
 * where an agent sends only its model calls, every run that ends on a tool
 * would look pending. Without tool calls in the context it reads nothing.
 */
export const toolPending: EndingReader = {
  cause: "tool_pending",
  read: async (turns, context) => {
    const out = new Map<string, FusionCause>();
    if (!context.toolCalls || !turns.some((turn) => turn.runId !== null)) return out;
    const tools = await context.toolCalls();
    if (tools.size === 0) return out;
    for (const { turnId, runId } of turns) {
      const run = runId === null ? undefined : context.runs.get(runId);
      if (runId === null || !run || run.failed) continue;
      const starts = (tools.get(runId) ?? []).map((call) => call.at);
      if (runEndedOnPendingTool(run.calls, starts)) out.set(turnId, "tool_pending");
    }
    return out;
  },
};
