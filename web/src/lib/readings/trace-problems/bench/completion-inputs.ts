import type {
  EndingContext,
  EndingTurn,
} from "@/lib/readings/trace-signals/outcomes/endings/types";
import type { RunEndings, RunSpan } from "@/lib/readings/trace-signals/outcomes/run-queries";
import { endingsReadOf } from "@/lib/readings/trace-signals/signals/cut-off";
import type { RunToolCall } from "@/lib/readings/trace-signals/signals/hidden-error";
import { endedInLoop } from "@/lib/readings/trace-signals/signals/loops";
import { DEFAULT_PROBLEM_THRESHOLDS } from "../thresholds";
import { buildTimelines } from "../timeline";
import type { ModelCall, RunSummary, SessionTimeline, ToolCall } from "../types";
import type { BenchWindow } from "./cases";

/**
 * One bench window as task completion's silent-cause readers see it: each
 * session is one turn, its run keyed by the session id, with its model calls,
 * its span and its tool calls (what `loadRunEndings` and `loadRunToolCalls`
 * load from a live project). The bench sends no reply text, so the readers of
 * words (`claimed_without_action`, `abandoned`) read nothing here.
 */
export function readerInputs(window: BenchWindow): {
  timelines: SessionTimeline[];
  turns: EndingTurn[];
  context: EndingContext;
} {
  const timelines = buildTimelines(window.rows);
  const summaries = new Map((window.runs ?? []).map((run) => [run.traceId, run]));
  const turns: EndingTurn[] = [];
  const runs = new Map<string, RunEndings>();
  const tools = new Map<string, RunToolCall[]>();
  for (const timeline of timelines) {
    const calls = [...timeline.calls].sort((a, b) => a.at - b.at);
    turns.push({
      turnId: timeline.sessionId,
      sessionId: timeline.sessionId,
      runId: timeline.sessionId,
      loop: endedInLoop(calls, DEFAULT_PROBLEM_THRESHOLDS),
    });
    const models = [...timeline.modelCalls].sort((a, b) => a.at - b.at);
    const traceId = models[0]?.traceId ?? calls[0]?.traceId ?? null;
    const summary = traceId === null ? undefined : summaries.get(traceId);
    runs.set(timeline.sessionId, {
      failed: summary?.failed ?? false,
      calls: models.map((model) => ({
        at: model.at,
        finishReason: model.finishReason ?? null,
        outputTokens: model.outputReported === false ? null : model.outputTokens,
        failed: model.failed === true,
        reasoningTokens: model.reasoningTokens ?? null,
      })),
      ...(summary ? { span: spanOf(summary, calls, models) } : {}),
    });
    // As the loader gives them: a run with no tool call has no entry.
    if (calls.length > 0)
      tools.set(
        timeline.sessionId,
        calls.map((call) => ({
          toolId: call.toolId,
          traceId: call.traceId ?? null,
          at: call.at,
          ok: call.outcome === "ok",
          resultError: call.resultError ?? null,
        })),
      );
  }
  const context: EndingContext = {
    projectId: "bench",
    runs,
    endingsRead: endingsReadOf([...runs.values()].map((run) => run.calls)),
    toolCalls: async () => tools,
    // The bench names no asked-for tool: it stands for one the window shows running.
    pendingTools: async (turnIds) => {
      const [first] = [...tools.values()].flat();
      return new Map(turnIds.map((id) => [id, first ? [first.toolId] : []]));
    },
  };
  return { timelines, turns, context };
}

/**
 * A run's span as `loadRunEndings` reads it: the end of its last tool or model
 * call, capped at the run's end; the run's end while a tool call is still open.
 */
function spanOf(
  run: RunSummary,
  calls: readonly ToolCall[],
  models: readonly ModelCall[],
): RunSpan {
  const end = run.at + run.durationMs;
  const ends = [
    ...calls.map((call) => (call.outcome === "unfinished" ? end : call.at + (call.tookMs ?? 0))),
    ...models.map((model) => model.at + (model.tookMs ?? 0)),
  ];
  return {
    at: run.at,
    durationMs: run.durationMs,
    lastActiveAt: ends.length === 0 ? null : Math.min(end, Math.max(run.at, ...ends)),
  };
}
