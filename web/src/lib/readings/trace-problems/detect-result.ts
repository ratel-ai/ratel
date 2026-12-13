import type { WindowFindings } from "./detect-window";
import type { ProblemInstance, ProblemMetric, SessionTimeline, ToolCall } from "./types";

/**
 * An error hidden in an ok result (`hidden_error`): a tool call that reported
 * no error, whose result text opens with one (ingest's `resultErrorOf`: "Error:
 * …", a traceback, "Permission denied", "403 Forbidden"…), and that the agent
 * did not call again at once. Such a call is counted as a success everywhere
 * else, and the agent went on as if it were one. A result whose structure says
 * it failed (`{"ok": false}`, `isError: true`) is a failed call already, read
 * by the error kinds; this reads only the text.
 *
 * One issue a tool: the tool is where the error should be reported. Read only
 * on calls whose result was captured; events ingested before the flag existed
 * carry none, so the rule reads new events only. Pure.
 */

const round = (value: number, places = 4): number =>
  Math.round(value * 10 ** places) / 10 ** places;

/** The agent called the same tool again within this many tool calls: it saw the error. */
const RETRY_WITHIN = 1;

/** Each hidden error the agent did not act on, one occurrence a call; and each tool's figures over the window. */
export function detectHiddenErrors(timelines: readonly SessionTimeline[]): WindowFindings {
  const instances: ProblemInstance[] = [];
  const byTool = new Map<
    string,
    { captured: number; hidden: number; retried: number; classes: Map<string, number> }
  >();
  // The control a fix stands on (`proof.ts`): what the agent does after a failure that is marked as one.
  const marked = new Map<string, { failures: number; retried: number }>();
  for (const timeline of timelines) {
    const calls = [...timeline.calls].sort((a, b) => a.at - b.at);
    calls.forEach((call, index) => {
      if (call.outcome === "error") {
        const seen = marked.get(call.toolId) ?? { failures: 0, retried: 0 };
        marked.set(call.toolId, seen);
        seen.failures += 1;
        if (retriedAtOnce(calls, index)) seen.retried += 1;
      }
      if (!call.resultCaptured) return;
      const tool = byTool.get(call.toolId) ?? {
        captured: 0,
        hidden: 0,
        retried: 0,
        classes: new Map<string, number>(),
      };
      byTool.set(call.toolId, tool);
      tool.captured += 1;
      if (call.outcome !== "ok" || !call.resultError) return;
      tool.hidden += 1;
      tool.classes.set(call.resultError, (tool.classes.get(call.resultError) ?? 0) + 1);
      if (retriedAtOnce(calls, index)) {
        tool.retried += 1;
        return;
      }
      instances.push(instanceOf(timeline, call));
    });
  }
  if (instances.length === 0) return { instances: [], facts: new Map() };
  const facts = new Map<string, Record<string, ProblemMetric>>();
  const everyTool = [...marked.values()].reduce(
    (total, one) => ({
      failures: total.failures + one.failures,
      retried: total.retried + one.retried,
    }),
    { failures: 0, retried: 0 },
  );
  for (const [toolId, tool] of byTool) {
    if (tool.hidden === 0) continue;
    const top = [...tool.classes].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]!;
    facts.set(`hidden_error:${toolId}`, {
      capturedCalls: tool.captured,
      hiddenCalls: tool.hidden,
      hiddenRate: round(tool.hidden / tool.captured),
      retried: tool.retried,
      errorClass: top[0],
      errorClassShare: round(top[1] / tool.hidden),
      markedFailures: marked.get(toolId)?.failures ?? 0,
      markedRetried: marked.get(toolId)?.retried ?? 0,
      projectMarkedFailures: everyTool.failures,
      projectMarkedRetried: everyTool.retried,
    });
  }
  return { instances, facts };
}

/** The agent's next call in the same run is the same tool: it saw that the call failed. */
function retriedAtOnce(calls: readonly ToolCall[], index: number): boolean {
  const call = calls[index]!;
  return calls
    .slice(index + 1, index + 1 + RETRY_WITHIN)
    .some(
      (other) => (other.traceId ?? null) === (call.traceId ?? null) && other.toolId === call.toolId,
    );
}

function instanceOf(timeline: SessionTimeline, call: ToolCall): ProblemInstance {
  return {
    kind: "hidden_error",
    subjectKey: call.toolId,
    toolIds: [call.toolId],
    sessionId: timeline.sessionId,
    startAt: call.at,
    endAt: call.at + (call.tookMs ?? 0),
    calls: 1,
    toolMs: call.tookMs ?? 0,
    argsBytes: call.argsBytes ?? 0,
    eventId: call.eventId,
    eventIds: [call.eventId],
    costUsd: null,
    tokens: 0,
    metrics: { hidden: 1 },
  };
}
