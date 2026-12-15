import { createHash } from "node:crypto";
import { attrNumber, attrString } from "./anyvalue";
import { EXECUTE_TOOL, GEN_AI } from "./constants";
import { TIME_TO_FIRST_CHUNK_S } from "./first-token";
import { isAnchor, isExecuteTool } from "./group";
import type { AttrMap, DecodedEvent, DecodedSpan } from "./types";

/**
 * Model calls and tool calls from Codex CLI's trace export (`codex-rs/otel`, issue #793).
 *
 * Codex puts no `gen_ai.*` key on its spans. It records each model response and each tool run
 * as a span event, on its `codex_otel.trace_safe` target:
 * - `codex.sse_event` with `event.kind` = `response.completed`: the model and the token counts
 *   (`input_token_count`, `output_token_count`, `cached_token_count`, …), often as strings;
 * - `codex.tool_result`: `tool_name`, `call_id`, `duration_ms` and `success`;
 * - `codex.api_request`: the HTTP request of a response, with its `duration_ms`;
 * - `codex.conversation_starts`: the conversation's `provider_name`.
 * Every one carries `conversation.id`. The span event's own name is a source location, so the
 * `event.name` attribute says which event it is.
 *
 * This returns new spans for them, in the same trace: one `chat` span per completed response and
 * one `execute_tool` span per tool result, under the model call that came before it. Ingest adds
 * them to the batch, and every reader of model calls, tools and sessions takes them as is.
 *
 * - It never changes a span it reads.
 * - A span that already is a model call or a tool call gives none: a Codex that sends `gen_ai.*`
 *   itself is not counted twice.
 * - Ids come from the trace, the span and the event's place in it, so a batch sent again gives
 *   the same spans.
 */

const EVENT = {
  completed: "codex.sse_event",
  toolResult: "codex.tool_result",
  apiRequest: "codex.api_request",
  conversationStarts: "codex.conversation_starts",
} as const;

const RESPONSE_COMPLETED = "response.completed";
const SPAN_KIND_INTERNAL = 1;
const SPAN_KIND_CLIENT = 3;
const STATUS_UNSET = 0;
const STATUS_ERROR = 2;

/** One Codex event, with the span that carries it and its place there. */
interface CodexEvent {
  span: DecodedSpan;
  index: number;
  name: string;
  event: DecodedEvent;
}

export function codexSpans(spans: readonly DecodedSpan[]): DecodedSpan[] {
  const events = spans.flatMap(codexEventsOf);
  if (events.length === 0) return [];
  const providers = providerByConversation(events);
  const byTrace = new Map<string, CodexEvent[]>();
  for (const item of events) {
    byTrace.set(item.span.traceId, [...(byTrace.get(item.span.traceId) ?? []), item]);
  }
  return [...byTrace.values()].flatMap((trace) => traceSpans(trace, providers));
}

/** The model calls and tool calls of one trace, in time order. */
function traceSpans(events: CodexEvent[], providers: Map<string, string>): DecodedSpan[] {
  const ordered = [...events].sort((a, b) => a.event.timeUnixMs - b.event.timeUnixMs);
  const out: DecodedSpan[] = [];
  let lastCall: DecodedSpan | null = null;
  let lastRequestStart: number | null = null;
  for (const item of ordered) {
    if (item.name === EVENT.apiRequest) {
      lastRequestStart = item.event.timeUnixMs - (durationMs(item.event) ?? 0);
    } else if (item.name === EVENT.completed && isCompletedResponse(item.event)) {
      const after = Math.max(
        item.span.startUnixMs,
        lastCall?.endUnixMs ?? Number.NEGATIVE_INFINITY,
      );
      const start =
        lastRequestStart !== null && lastRequestStart >= after ? lastRequestStart : after;
      lastCall = modelCall(item, Math.min(start, item.event.timeUnixMs), providers);
      lastRequestStart = null;
      out.push(lastCall);
    } else if (item.name === EVENT.toolResult) {
      const tool = toolCall(item, lastCall);
      if (tool) out.push(tool);
    }
  }
  return out;
}

function modelCall(
  item: CodexEvent,
  startUnixMs: number,
  providers: Map<string, string>,
): DecodedSpan {
  const a = item.event.attributes;
  const conversationId = attrString(a, "conversation.id") ?? "";
  const model = attrString(a, "model") ?? attrString(a, "slug");
  const provider = providers.get(conversationId);
  const ttftMs = count(a, "ttft_ms");
  const attributes: AttrMap = {
    [GEN_AI.operationName]: "chat",
    [GEN_AI.conversationId]: conversationId,
    ...(model ? { [GEN_AI.requestModel]: model } : {}),
    ...(provider ? { [GEN_AI.providerName]: provider } : {}),
    ...usage(GEN_AI.usageInputTokens, count(a, "input_token_count")),
    ...usage(GEN_AI.usageOutputTokens, count(a, "output_token_count")),
    ...usage(GEN_AI.usageCacheRead, count(a, "cached_token_count")),
    ...usage(GEN_AI.usageCacheCreation, count(a, "cache_write_token_count")),
    ...usage(GEN_AI.usageReasoning, count(a, "reasoning_token_count")),
    ...(ttftMs !== undefined ? { [TIME_TO_FIRST_CHUNK_S]: ttftMs / 1000 } : {}),
  };
  return derivedSpan(item, {
    name: model ? `chat ${model}` : "chat",
    kind: SPAN_KIND_CLIENT,
    parentSpanId: item.span.spanId,
    startUnixMs,
    attributes,
    statusCode: STATUS_UNSET,
  });
}

function toolCall(item: CodexEvent, owner: DecodedSpan | null): DecodedSpan | null {
  const a = item.event.attributes;
  const toolName = attrString(a, "tool_name");
  if (!toolName) return null;
  const callId = attrString(a, "call_id");
  const end = item.event.timeUnixMs;
  const attributes: AttrMap = {
    [GEN_AI.operationName]: EXECUTE_TOOL,
    [GEN_AI.toolName]: toolName,
    [GEN_AI.conversationId]: attrString(a, "conversation.id") ?? "",
    ...(callId ? { [GEN_AI.toolCallId]: callId } : {}),
  };
  return derivedSpan(item, {
    name: `${EXECUTE_TOOL} ${toolName}`,
    kind: SPAN_KIND_INTERNAL,
    parentSpanId: owner?.spanId ?? item.span.spanId,
    startUnixMs: end - (durationMs(item.event) ?? 0),
    attributes,
    statusCode: String(a.success) === "false" ? STATUS_ERROR : STATUS_UNSET,
  });
}

function derivedSpan(
  item: CodexEvent,
  fields: Pick<
    DecodedSpan,
    "name" | "kind" | "parentSpanId" | "startUnixMs" | "attributes" | "statusCode"
  >,
): DecodedSpan {
  return {
    traceId: item.span.traceId,
    spanId: derivedSpanId(item),
    ...fields,
    endUnixMs: item.event.timeUnixMs,
    events: [],
    resourceAttributes: { ...item.span.resourceAttributes },
    scopeName: item.span.scopeName,
  };
}

/** 16 hex characters from the trace, the span and the event's place in it. */
function derivedSpanId(item: CodexEvent): string {
  return createHash("sha256")
    .update(`codex:${item.span.traceId}:${item.span.spanId}:${item.index}`)
    .digest("hex")
    .slice(0, 16);
}

/** The Codex events a span carries; none from a span that already is a model or tool call. */
function codexEventsOf(span: DecodedSpan): CodexEvent[] {
  if (isAnchor(span) || isExecuteTool(span)) return [];
  return span.events.flatMap((event, index) => {
    const name = attrString(event.attributes, "event.name") ?? event.name;
    if (!name.startsWith("codex.")) return [];
    if (!attrString(event.attributes, "conversation.id")) return [];
    return [{ span, index, name, event }];
  });
}

/** A response that completed, with token counts: a failed one carries an error and none. */
function isCompletedResponse(event: DecodedEvent): boolean {
  const a = event.attributes;
  if (attrString(a, "event.kind") !== RESPONSE_COMPLETED) return false;
  if (attrString(a, "error.message")) return false;
  return (
    count(a, "input_token_count") !== undefined || count(a, "output_token_count") !== undefined
  );
}

function providerByConversation(events: readonly CodexEvent[]): Map<string, string> {
  const providers = new Map<string, string>();
  for (const { name, event } of events) {
    if (name !== EVENT.conversationStarts) continue;
    const conversationId = attrString(event.attributes, "conversation.id");
    const provider = attrString(event.attributes, "provider_name");
    if (conversationId && provider) providers.set(conversationId, provider);
  }
  return providers;
}

function durationMs(event: DecodedEvent): number | undefined {
  return count(event.attributes, "duration_ms");
}

/** A count that is a finite number of 0 or more, from a number or a numeric string. */
function count(attributes: AttrMap, key: string): number | undefined {
  const value = attrNumber(attributes, key);
  return value !== undefined && value >= 0 ? value : undefined;
}

function usage(key: string, value: number | undefined): AttrMap {
  return value === undefined ? {} : { [key]: value };
}
