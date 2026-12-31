import type { RunTimelineSpan } from "@/lib/views/traces/run-timeline";

/**
 * The trace check of the traces step: what the first trace lets Ratel read, and what one change
 * to the instrumentation would add. Read from the trace's own spans, so it says nothing the trace
 * does not show. A person sees it the minute the first trace is in, not days later on a reading
 * that came out thin. What the trace carries is a name with a check mark and no more; only what
 * it lacks gets a sentence, the one that says what to change.
 */

export type TraceCheckId = "model" | "tools" | "tool_content";

export type TraceCheckItem = {
  id: TraceCheckId;
  /** The trace carries it. */
  ok: boolean;
  /** What it is, in two or three words. */
  label: string;
  /** For what the trace lacks: the one thing to change. Null for what it carries. */
  fix: string | null;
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
    ? { id: "model", ok: true, label: "Model calls", fix: null }
    : {
        id: "model",
        ok: false,
        label: "Model calls",
        fix: "Send your model calls as gen_ai chat spans to get cost and tokens.",
      };
  const toolCalls: TraceCheckItem =
    tools.length > 0
      ? { id: "tools", ok: true, label: "Tool calls", fix: null }
      : {
          id: "tools",
          ok: false,
          label: "Tool calls",
          fix: "None in this run. My findings start with a run that calls a tool.",
        };
  if (tools.length === 0) return [model, toolCalls];
  const content: TraceCheckItem = tools.some(hasToolContent)
    ? { id: "tool_content", ok: true, label: "Tool inputs and outputs", fix: null }
    : {
        id: "tool_content",
        ok: false,
        label: "Tool inputs and outputs",
        fix: "Turn on content capture to tell a retry from a new try.",
      };
  return [model, toolCalls, content];
}

/**
 * A tool that ran more than one time in a run without its inputs: Ratel cannot say if the second
 * call was a retry or a new try. Null for any other run, which has nothing to gain from the words.
 */
export function repeatedToolNote(spans: readonly RunTimelineSpan[]): string | null {
  const tools = spans.filter(isToolCall);
  if (tools.some(hasToolContent)) return null;
  const calls = new Map<string, number>();
  for (const { attributes } of tools) {
    const toolName = attributes["gen_ai.tool.name"];
    if (typeof toolName === "string") calls.set(toolName, (calls.get(toolName) ?? 0) + 1);
  }
  const most = [...calls].sort(([, a], [, b]) => b - a)[0];
  return most && most[1] > 1
    ? `${most[0]} ran ${most[1]} times. Turn on content capture to tell a retry from a new try.`
    : null;
}
