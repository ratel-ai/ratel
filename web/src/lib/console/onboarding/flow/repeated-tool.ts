import type { RunTimelineSpan } from "@/lib/views/traces/run-timeline";

const TOOL_CONTENT_KEYS = ["gen_ai.tool.call.arguments", "gen_ai.tool.call.result"] as const;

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

/** The note of one trace, from its spans as the trace page reads them. */
export async function readRepeatedToolNote(
  projectId: string,
  traceId: string,
): Promise<string | null> {
  const { loadTraceViewProps } = await import("@/lib/views/traces/trace-view-props");
  const props = await loadTraceViewProps(projectId, traceId, {
    listHref: "",
    compareHref: "",
    tab: undefined,
    spanId: null,
  });
  return props && repeatedToolNote(props.waterfall.rows.map((row) => row.span));
}

const isToolCall = (span: RunTimelineSpan): boolean =>
  span.operationName === "execute_tool" || span.spanClass === "tool";

const hasToolContent = (span: RunTimelineSpan): boolean =>
  TOOL_CONTENT_KEYS.some((key) => span.attributes[key] !== undefined);
