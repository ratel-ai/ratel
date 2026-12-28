import { toolName } from "@/lib/readings/trace-signals/hallucinations/action-class";
import {
  CANT_TELL,
  type EndingFound,
  type EndingReader,
} from "@/lib/readings/trace-signals/outcomes/endings/types";
import { continuedRuns } from "@/lib/readings/trace-signals/signals/continued";
import { runEndedOnPendingTool } from "@/lib/readings/trace-signals/signals/cut-off";
import type { RunToolCall } from "@/lib/readings/trace-signals/signals/hidden-error";

/**
 * `tool_pending`: the run's last model call asked for a tool and no tool call
 * of the run started after it (`runEndedOnPendingTool`): a step cap, a crash
 * or a restart ended the run. A run that failed is a failure the rules read
 * already. A run the session went on from at once (`continuedRuns`) stepped aside
 * for the next one: that is `CANT_TELL`, and the next run says how the task went.
 *
 * So is a run whose session ran that tool in a later run, however much later: it
 * may have waited for the person's approval.
 *
 * And so is a run that asked for a tool the window never shows running, or whose
 * tool is not known: the app may run it itself, outside the trace, and that is
 * how such a run ends well.
 *
 * Read only where the window's runs export tool calls (some run has one):
 * where an agent sends only its model calls, every run that ends on a tool
 * would look pending. Without tool calls in the context it reads nothing.
 */
export const toolPending: EndingReader = {
  cause: "tool_pending",
  read: async (turns, context) => {
    const out = new Map<string, EndingFound>();
    if (!context.toolCalls || !turns.some((turn) => turn.runId !== null)) return out;
    const tools = await context.toolCalls();
    if (tools.size === 0) return out;
    const continued = continuedRuns(
      turns.flatMap(({ runId, sessionId }) => {
        const span = runId === null ? undefined : context.runs.get(runId)?.span;
        return runId !== null && span
          ? [{ runId, sessionId, at: span.at, endAt: span.at + span.durationMs }]
          : [];
      }),
    );
    const bySession = new Map<string, RunToolCall[]>();
    for (const { runId, sessionId } of turns) {
      const own = runId === null ? undefined : tools.get(runId);
      if (own) bySession.set(sessionId, [...(bySession.get(sessionId) ?? []), ...own]);
    }
    const pending: Array<{ turnId: string; runId: string; sessionId: string; at: number }> = [];
    for (const { turnId, runId, sessionId } of turns) {
      const run = runId === null ? undefined : context.runs.get(runId);
      if (runId === null || !run || run.failed) continue;
      const starts = (tools.get(runId) ?? []).map((call) => call.at);
      if (runEndedOnPendingTool(run.calls, starts))
        pending.push({ turnId, runId, sessionId, at: Math.max(...run.calls.map(({ at }) => at)) });
    }
    if (pending.length === 0) return out;
    const traced = new Set([...tools.values()].flat().map((call) => toolName(call.toolId)));
    const asked = await context.pendingTools?.(pending.map(({ turnId }) => turnId));
    for (const { turnId, runId, sessionId, at } of pending) {
      const names = asked?.get(turnId) ?? [];
      const wanted = new Set(names.map(toolName));
      const ranLater = (bySession.get(sessionId) ?? []).some(
        (call) => call.at > at && wanted.has(toolName(call.toolId)),
      );
      const runsHere = names.length > 0 && names.every((name) => traced.has(toolName(name)));
      out.set(turnId, runsHere && !ranLater && !continued.has(runId) ? "tool_pending" : CANT_TELL);
    }
    return out;
  },
};
