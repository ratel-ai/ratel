import type { EvalJudgeEvidence } from "@/lib/contracts/eval-judge";
import {
  buildTraceContentView,
  earlierToolCallIds,
  joinToolCalls,
  preferSpanContent,
  type TraceContentView,
  type TraceToolCallView,
} from "@/lib/ingest/otlp/content-view";
import { loadPayloadContentSafely } from "@/lib/synthesis/traces/payload-content";
import { getTraceSpansWithTruncation } from "@/lib/synthesis/traces/queries";
import { conversationMessages } from "@/lib/synthesis/traces/v2/conversation";
import { buildTraceWaterfall } from "@/lib/synthesis/traces/waterfall";
import { contentOptIn } from "@/lib/views/session-replay/runs";

/** The status code of a span that failed. */
const SPAN_ERROR = 2;

/** What was asked in a trace, what the agent did and what it answered; captured text, so never logged. */
export interface TraceConversation {
  input: string;
  output: string;
  /** The calls of this run, each one once. */
  toolCalls: EvalJudgeEvidence["toolCalls"];
}

/**
 * The trace's conversation, read as `get_trace_conversation` reads it. Null when no message content
 * was captured, or when the project does not let the product read it.
 */
export async function loadTraceConversation(
  projectId: string,
  traceId: string,
): Promise<TraceConversation | null> {
  if (!(await contentOptIn(projectId))) return null;
  const { spans } = await getTraceSpansWithTruncation(projectId, traceId);
  const ordered = buildTraceWaterfall(spans).rows.map((row) => row.span);
  const payload = await loadPayloadContentSafely(projectId, traceId, "scorer_judge");
  return conversationOf(ordered, payload?.view ?? null);
}

/** The conversation of the spans of one trace, in order. Pure. */
export function conversationOf(
  ordered: Parameters<typeof buildTraceContentView>[0],
  payload: TraceContentView | null,
): TraceConversation | null {
  const content = preferSpanContent(buildTraceContentView(ordered), payload);
  const messages = conversationMessages(content.messages).filter((message) => !message.earlier);
  const input = messages
    .filter((message) => message.role === "user")
    .map((message) => message.text)
    .join("\n\n");
  const output = messages.findLast((message) => message.role === "assistant")?.text ?? "";
  if (!input && !output) return null;
  const tools = new Set(ordered.flatMap((span) => (span.spanClass === "tool" ? span.spanId : [])));
  return {
    input,
    output,
    toolCalls: ownToolCalls(content.toolCalls, tools, earlierToolCallIds(ordered)),
  };
}

/**
 * Each model call repeats the calls before it, and a call can also have a span of its own, which
 * alone says whether it failed.
 */
function ownToolCalls(
  calls: readonly TraceToolCallView[],
  toolSpans: ReadonlySet<string>,
  earlier: ReadonlySet<string>,
): TraceConversation["toolCalls"] {
  const own = calls.filter((call) => !call.earlier && !earlier.has(call.id));
  const said = new Map<string, TraceToolCallView>();
  for (const call of own) {
    if (toolSpans.has(call.spanId)) continue;
    const known = said.get(call.id);
    said.set(call.id, known ? { ...known, result: known.result ?? call.result } : call);
  }
  const ran = own.filter(({ spanId }) => toolSpans.has(spanId));
  return joinToolCalls(ran, [...said.values()]).map((call) => {
    const { name, arguments: args, result, spanId, statusCode } = call;
    const failed = statusCode === SPAN_ERROR && toolSpans.has(spanId);
    const text = result ?? "(not captured)";
    return {
      name,
      arguments: args ?? "not captured",
      ...(failed
        ? { error: typeof text === "string" ? text : JSON.stringify(text) }
        : { result: text }),
    };
  });
}
