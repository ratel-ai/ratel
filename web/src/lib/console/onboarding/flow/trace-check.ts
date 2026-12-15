import type { RunTimelineSpan } from "@/lib/views/traces/run-timeline";

/**
 * The trace check of the traces step: what the first trace lets Ratel read, and what one change
 * to the instrumentation would add. Read from the trace's own spans, so it says nothing the trace
 * does not show. A person sees it the minute the first trace is in, not days later on a reading
 * that came out thin.
 */

export type TraceCheckId = "model" | "tools" | "tool_content";

export type TraceCheckItem = {
  id: TraceCheckId;
  /** The trace carries it. */
  ok: boolean;
  /** What it is, in two or three words. */
  label: string;
  /** With it: what Ratel reads from it. Without it: what to change, and what that adds. */
  detail: string;
};

const TOOL_CONTENT_KEYS = ["gen_ai.tool.call.arguments", "gen_ai.tool.call.result"] as const;

const isModelCall = (span: RunTimelineSpan): boolean =>
  span.operationName === "chat" ||
  span.operationName === "text_completion" ||
  span.operationName === "generate_content";

const isToolCall = (span: RunTimelineSpan): boolean =>
  span.operationName === "execute_tool" || span.spanClass === "tool";

const hasToolContent = (span: RunTimelineSpan): boolean =>
  TOOL_CONTENT_KEYS.some((key) => span.attributes[key] !== undefined);

/**
 * The check of one trace. The tool content line shows only for a trace with a tool call: a run
 * that called no tool says nothing of what its tool calls would carry.
 */
export function traceCheck(spans: readonly RunTimelineSpan[]): TraceCheckItem[] {
  const tools = spans.filter(isToolCall);
  const model: TraceCheckItem = spans.some(isModelCall)
    ? {
        id: "model",
        ok: true,
        label: "Model calls",
        detail: "I read each call's model, tokens and time.",
      }
    : {
        id: "model",
        ok: false,
        label: "Model calls",
        detail:
          "This trace has no model call span (gen_ai.operation.name = chat). Send them, and I read cost, tokens and what the model did between tool calls.",
      };
  const toolCalls: TraceCheckItem =
    tools.length > 0
      ? {
          id: "tools",
          ok: true,
          label: "Tool calls",
          detail: "I read which tools ran, in what order, how long each took and which failed.",
        }
      : {
          id: "tools",
          ok: false,
          label: "Tool calls",
          detail:
            "This run called no tool. Most of what I find is about tools (failures, retries, detours), so it starts with a run that calls one.",
        };
  if (tools.length === 0) return [model, toolCalls];
  const content: TraceCheckItem = tools.some(hasToolContent)
    ? {
        id: "tool_content",
        ok: true,
        label: "Tool inputs and outputs",
        detail: "I can tell a retry with the same input from a new try, and an empty result.",
      }
    : {
        id: "tool_content",
        ok: false,
        label: "Tool inputs and outputs",
        detail:
          "Not sent. Turn on content capture, and I can tell a retry with the same input from a new try, and flag tools that come back empty.",
      };
  return [model, toolCalls, content];
}
