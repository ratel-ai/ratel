import { createHash } from "node:crypto";
import { redactErrorText } from "@/lib/ingest/otlp-raw/redact";
import type { ParsedTraceEvent } from "@/lib/ingest/trace-events/parse";
import { cutText } from "@/lib/platform/storable";
import { attrBool, attrString } from "./anyvalue";
import {
  ancestorsOf,
  firstString,
  indexSpans,
  parsedValue,
  resolveUp,
  sessionOfSpan,
  USER_KEYS,
} from "./attr-resolve";
import { GEN_AI } from "./constants";
import {
  mcpServerOfCall,
  NO_SPAN_DIMENSIONS,
  namedAgentOf,
  type SpanDimensionsById,
} from "./dimensions";
import { promptOf } from "./prompt-text";
import { plausibleOccurredAt } from "./reconstruct";
import { isRecordOfAThing } from "./result-record";
import {
  mcpServerOf,
  skillNameOf,
  type ToolDialect,
  toolNameOf,
  toolSpanDialect,
} from "./span-facts";
import type { DecodedSpan } from "./types";

/**
 * Bridge a customer's own OTel tool-call spans into the turn ledger.
 *
 * Agent health reads only `trace_events`. Hosts on the Ratel SDK publish
 * `invoke_*` facts directly; hosts that only point an OTel exporter at us send
 * tool calls as spans, which until now never reached the ledger. Each tool span
 * becomes one `invoke_end` (or `invoke_error`) row on the `otlp` lane: an
 * unpaired end is a complete step to the segmenter, so no start row is needed.
 *
 * No content leaves here. Arguments and results are reduced to an argument hash,
 * an "empty result" bit and, for a result that reports a failure, an error type
 * naming its HTTP status and error code; the text itself is never stored.
 *
 * Idempotent: the client-event id is the span's own ids, which exporter retries
 * reuse, so a re-export collides on the deterministic trace-event id.
 */

const CALL_ID_KEYS = [GEN_AI.toolCallId, "tool.id", "ai.toolCall.id", "tool_use_id"] as const;
/** The keys of a tool call's arguments and result, by convention: captured text. */
export const ARGUMENT_KEYS = [
  GEN_AI.toolCallArguments,
  "ai.toolCall.args",
  "gcp.vertex.agent.tool_call_args",
  "tool_arguments",
  "traceloop.entity.input",
  "input.value",
] as const;
export const RESULT_KEYS = [
  GEN_AI.toolCallResult,
  "ai.toolCall.result",
  "gcp.vertex.agent.tool_response",
  "tool_response",
  "traceloop.entity.output",
  "output.value",
] as const;
const MAX_ID = 256;
const MAX_ERROR_TYPE = 256;
const STATUS_ERROR = 2;
const KIND_SERVER = 2;
const KIND_CLIENT = 3;

/** Strings a tool returns when it found nothing. */
const EMPTY_TEXT =
  /^(?:|null|none|n\/a|no (?:results?|matches?|items?|records?)(?: found)?|not found)\.?$/i;
const EMPTY_LIST_KEYS = ["results", "items", "data", "content", "matches", "records"] as const;

/** Whether a captured tool result says "nothing found". */
export function isEmptyResult(value: unknown): boolean {
  const parsed = typeof value === "string" ? parsedValue(value) : value;
  if (parsed === null || parsed === undefined) return true;
  if (typeof parsed === "string") return EMPTY_TEXT.test(parsed.trim());
  if (Array.isArray(parsed)) return parsed.length === 0;
  if (typeof parsed !== "object") return false;
  const record = parsed as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length === 0) return true;
  return EMPTY_LIST_KEYS.some((key) => {
    const list = record[key];
    return Array.isArray(list) && (list.length === 0 || list.every(isBlankContentPart));
  });
}

function isBlankContentPart(part: unknown): boolean {
  if (!part || typeof part !== "object") return false;
  const text = (part as Record<string, unknown>).text;
  return typeof text === "string" && EMPTY_TEXT.test(text.trim());
}

/** The tool call's error type, or null when it succeeded. */
export function toolErrorType(span: DecodedSpan): string | null {
  const errorType = attrString(span.attributes, "error.type")?.trim();
  const status = attrString(span.attributes, "gen_ai.tool.status")?.toLowerCase();
  const failedFlag = attrBool(span.attributes, "success") === false;
  const exception = span.events.find((e) => e.name === "exception");
  const failed =
    span.statusCode === STATUS_ERROR ||
    Boolean(errorType) ||
    (status !== undefined && status !== "success" && status !== "ok") ||
    failedFlag ||
    Boolean(exception);
  if (!failed) return null;
  const named =
    errorType ||
    attrString(span.attributes, "error_type") ||
    (exception ? attrString(exception.attributes, "exception.type") : undefined) ||
    (status && status !== "success" ? status : undefined);
  return cutText(named ?? "error", MAX_ERROR_TYPE);
}

/** The most of a failed call's error words that are kept. */
const MAX_ERROR_TEXT = 500;

/**
 * A failed call's error in words: the span's status message, else its exception's message, cut
 * short; null when the span sent none. Kept beside the type (`error_text`) for the readings that
 * read what an error says (hallucinations, `error-shapes.ts`). Keys and passwords are masked before
 * the cut; ingest also redacts both sources first when the project's PII policy is on
 * (`pii/telemetry.ts`, `redactSpans`). A tool's result is not
 * read here: its text is content, kept only where the project sends content.
 */
export function toolErrorText(span: DecodedSpan): string | null {
  const exception = span.events.find((e) => e.name === "exception");
  const text =
    span.statusMessage?.trim() ||
    (exception ? attrString(exception.attributes, "exception.message")?.trim() : undefined);
  return text ? redactErrorText(text).slice(0, MAX_ERROR_TEXT) : null;
}

const CLAUDE_CODE_TOOL = "claude_code.tool";
const CLAUDE_CODE_EXECUTION = "claude_code.tool.execution";

/**
 * How a Claude Code tool call failed, or null. Claude Code always ends its
 * `claude_code.tool` span UNSET and reports a failure on the direct child that
 * ran the tool (#850): error status, and the class in `error_class` (2.1.268
 * and later). The child's `error` is not read: it can hold the whole message.
 * Only spans of one export are joined, as in `attr-resolve.ts`.
 */
function claudeCodeFailure(
  span: DecodedSpan,
  childrenOf: ReadonlyMap<string, readonly DecodedSpan[]>,
): { type: string; text: string | null } | null {
  if (span.name !== CLAUDE_CODE_TOOL) return null;
  for (const child of childrenOf.get(span.spanId) ?? []) {
    if (child.name !== CLAUDE_CODE_EXECUTION) continue;
    const type = toolErrorType(child);
    if (!type) continue;
    const named = attrString(child.attributes, "error_class")?.trim();
    return { type: cutText(named || type, MAX_ERROR_TYPE), text: toolErrorText(child) };
  }
  return null;
}

/** A result cut short (an import keeps a few kilobytes) still opens like this when it failed. */
const FAILED_PREFIX = /^\s*\{\s*"(?:ok|success)"\s*:\s*false\b|^\s*\{\s*"isError"\s*:\s*true\b/;
/** The innermost error code a failed result names, as `"error":"tool_not_declared"`. */
const ERROR_CODE = /\\?"(?:error|code|reason)\\?"\s*:\s*\\?"([a-z][a-z0-9]*(?:_[a-z0-9]+)+)\\?"/g;
const HTTP_STATUS = /\bHTTP (\d{3})\b/;
const MAX_CODE = 64;

/**
 * Why a call that ran without an error status failed anyway, from its
 * captured result: many tools report failure as data (`{"ok": false, "error":
 * …}`, `{"success": false}`, an MCP `{"isError": true}` result, a top-level
 * `error` or failed `status`). Null when the result does not say so, was not
 * captured, or is the record of another thing that failed (`result-record.ts`). The
 * type reads `result`, then the HTTP status and the innermost error code the
 * text names when it has them, e.g. `result:http_403:tool_not_declared`.
 */
export function resultFailure(span: DecodedSpan): string | null {
  for (const key of RESULT_KEYS) {
    if (key in span.attributes) return resultFailureOf(span.attributes[key]);
  }
  return null;
}

export function resultFailureOf(value: unknown): string | null {
  const raw =
    typeof value === "string"
      ? value
      : value === undefined || value === null
        ? ""
        : JSON.stringify(value);
  const parsed = typeof value === "string" ? parsedValue(value) : value;
  let failed: boolean;
  let status: number | null = null;
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const r = parsed as Record<string, unknown>;
    const fine = r.ok === true || r.success === true;
    const error = r.error;
    const saysFailed =
      (typeof r.status === "string" && /^(?:error|failed|failure)$/i.test(r.status)) ||
      (error !== undefined && error !== null && error !== false && error !== "");
    failed =
      r.ok === false ||
      r.success === false ||
      r.isError === true ||
      (saysFailed && !fine && !isRecordOfAThing(r));
    for (const key of ["status", "statusCode", "status_code"]) {
      const n = r[key];
      if (typeof n === "number" && n >= 400 && n < 600) status = n;
    }
  } else {
    failed = FAILED_PREFIX.test(raw);
  }
  if (!failed) return null;
  const http = raw.match(HTTP_STATUS)?.[1] ?? (status !== null ? String(status) : null);
  const code = [...raw.matchAll(ERROR_CODE)].at(-1)?.[1];
  return ["result", http ? `http_${http}` : null, code ? code.slice(0, MAX_CODE) : null]
    .filter(Boolean)
    .join(":");
}

/**
 * Plain-text openings that say a call failed, by class. Read only at the start
 * of the text: "0 errors found" or a page that mentions an error is a tool's
 * own answer. Looking something up and not finding it is an empty result, not
 * an error.
 */
const ERROR_OPENINGS: readonly (readonly [string, RegExp])[] = [
  [
    "exception",
    /^(?:[Tt]raceback \(most recent call last\)|[Uu]nhandled exception\b|[A-Za-z_][\w.]*(?:Exception|Error):\s)/,
  ],
  [
    "denied",
    // "Forbidden" alone or before a reason, never as the first word of a name ("Forbidden City").
    /^(?:(?:permission|access) denied|(?:forbidden|unauthori[sz]ed|not authori[sz]ed)\s*(?:$|[:.!(-]))/i,
  ],
  ["timeout", /^(?:timed? ?out\b|timeout\b|request timed out\b|deadline exceeded\b)/i],
  [
    "http",
    /^(?:HTTP\/?[\d.]*\s+)?[45]\d\d\s+(?:bad request|unauthorized|forbidden|not found|conflict|too many requests|internal server error|bad gateway|service unavailable|gateway time-?out)\b/i,
  ],
  // A dash joins a reason ("error - refused"), not a word ("Error-free").
  ["error", /^(?:\[?error\]?|err|fatal)(?:\s*[:!\]]|\s*-(?![a-z])|\s+\d{3}\b)/i],
  [
    "failed",
    /^(?:failed\b|failure\b|(?:unable to|could not|couldn't|cannot|can't)\s+(?!find\b|locate\b))/i,
  ],
];
/**
 * An opening that is a tool's own answer though it starts with an error word: a setting or a
 * count ("timeout: 30s", "Failed: 0, passed: 12", "failed 0 of 12 tests"), or a question
 * ("Cannot be empty? no, value ok"). A question is one before any colon, slash or equals sign,
 * so a path or a query string ("Failed to fetch /v1/search?q=abc") is never read as one.
 */
const ANSWER_OPENINGS: readonly RegExp[] = [
  /^[a-z]+(?:[ _-][a-z]+)?\s*[:=]\s*\d+(?:\.\d+)?\s*(?:%|ms|s|secs?|seconds?|m|mins?|minutes?|h|hours?)?\s*(?:$|[,;.]|of\b|and\b|passed\b)/i,
  /^[a-z]+\s+\d+\s+of\s+\d/i,
  /^[^.!\n:/=]*\?/,
];
/**
 * An error word alone before a number that is not 0 ("Error: 500", "failed: 3", "fatal: 1"): a
 * status code or a count of failures, so the opening stays an error whatever the answers say.
 */
const ERROR_WITH_NUMBER =
  /^(?:\[?error\]?|err|fatal|failed|failure)\s*[:=]\s*(?!0+(?:\.0+)?(?:\D|$))\d/i;
const MAX_OPENING = 200;

/** The text a captured result opens with: the string itself, or an MCP result's first text part. */
function resultOpening(value: unknown): string | null {
  const parsed = typeof value === "string" ? parsedValue(value) : value;
  if (typeof parsed === "string") return parsed.trim().slice(0, MAX_OPENING);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const content = (parsed as Record<string, unknown>).content;
  const first = Array.isArray(content) ? content[0] : undefined;
  const text = first && typeof first === "object" ? (first as Record<string, unknown>).text : null;
  return typeof text === "string" ? text.trim().slice(0, MAX_OPENING) : null;
}

/**
 * The class of failure a call's plain-text result opens with, when the call
 * itself reported none: `exception`, `denied`, `timeout`, `http`, `error` or
 * `failed`. Null when the result does not open with one, was not captured, or
 * says the tool does not exist (read on its own). A result whose structure
 * says it failed is a failed call already (`resultFailure`). Recorded beside
 * the call's outcome and never changing it; the text is not kept.
 */
export function resultErrorOf(value: unknown): string | null {
  const opening = resultOpening(value);
  if (!opening || EMPTY_TEXT.test(opening) || NO_SUCH_TOOL.test(opening)) return null;
  if (!ERROR_WITH_NUMBER.test(opening) && ANSWER_OPENINGS.some((answer) => answer.test(opening)))
    return null;
  for (const [kind, opens] of ERROR_OPENINGS) if (opens.test(opening)) return kind;
  return null;
}

function resultError(span: DecodedSpan): string | null {
  for (const key of RESULT_KEYS) {
    if (key in span.attributes) return resultErrorOf(span.attributes[key]);
  }
  return null;
}

/** Opens a framework's plain-text answer to a tool name it does not know. Anchored: "User not found" is a tool's own answer. */
const NO_SUCH_TOOL =
  /^\s*(?:error:?\s*)?(?:(?:tool|function)\s+['"`]?[\w.:/-]+['"`]?\s+(?:not found|does not exist|is not available)|unknown (?:tool|function)\b|no such (?:tool|function)\b|['"`]?[\w.:/-]+['"`]?\s+is not a valid tool\b)/i;

/**
 * Whether a captured plain-text result says the called tool does not exist.
 * Recorded beside the call's outcome and never changing it: only the
 * `unknown_tool` guard reads it, so that such a call does not vouch for the name.
 */
function resultSaysNoSuchTool(span: DecodedSpan): boolean {
  for (const key of RESULT_KEYS) {
    if (key in span.attributes) {
      const value = span.attributes[key];
      return typeof value === "string" && NO_SUCH_TOOL.test(value);
    }
  }
  return false;
}

/**
 * A hash the emitter computed itself (RTL-410): a host that never sends a
 * tool's arguments can still say two calls were the same call. Stored apart,
 * as `sent_arg_hash`: `arg_hash` stays the hash of the sent arguments, and
 * only the run-level readings read the sent one (ADR-0020).
 */
export const ARG_HASH_KEY = "ratel.tool.arg_hash";
const MAX_ARG_HASH = 64;

function sentArgumentHash(span: DecodedSpan): string | null {
  const sent = attrString(span.attributes, ARG_HASH_KEY)?.trim();
  return sent ? cutText(sent, MAX_ARG_HASH) : null;
}

function argumentHash(span: DecodedSpan): string | null {
  for (const key of ARGUMENT_KEYS) {
    const raw = span.attributes[key];
    if (raw === undefined || raw === null) continue;
    const text = typeof raw === "string" ? raw : JSON.stringify(raw);
    return createHash("sha256").update(text).digest("hex").slice(0, 16);
  }
  return null;
}

function resultEmpty(span: DecodedSpan): boolean | null {
  for (const key of RESULT_KEYS) {
    if (key in span.attributes) return isEmptyResult(span.attributes[key]);
  }
  return null;
}

/** A tool span nested inside another tool span is the same call seen twice
 * (a framework span wrapping an MCP client span): only the outer one counts. */
function insideAnotherToolSpan(span: DecodedSpan, byId: ReadonlyMap<string, DecodedSpan>): boolean {
  return ancestorsOf(span, byId).some((a) => toolSpanDialect(a) !== null);
}

const isMcpCall = (span: DecodedSpan, kind: number): boolean =>
  span.kind === kind && toolSpanDialect(span) === "mcp";

/**
 * The span that names one tool call across processes. An MCP client
 * propagates the context of the span that sends `tools/call` (the MCP Python
 * SDK's `MCP send tools/call`), so the server's `tools/call` span is that span's
 * child, exported by another process in another request. Both sides key the
 * call by that sending span: the client by its deepest MCP client span in the
 * batch, the server by its remote parent. The row ids then collide and the
 * store keeps one, whichever side arrives first.
 */
function callSpanId(
  span: DecodedSpan,
  byId: ReadonlyMap<string, DecodedSpan>,
  childrenOf: ReadonlyMap<string, readonly DecodedSpan[]>,
): string {
  if (isMcpCall(span, KIND_SERVER) && span.parentSpanId && !byId.has(span.parentSpanId)) {
    return span.parentSpanId;
  }
  let deepest = { id: span.spanId, depth: -1 };
  const seen = new Set<string>();
  const walk = (parent: DecodedSpan, depth: number): void => {
    for (const child of childrenOf.get(parent.spanId) ?? []) {
      if (seen.has(child.spanId)) continue;
      seen.add(child.spanId);
      if (isMcpCall(child, KIND_CLIENT) && depth > deepest.depth)
        deepest = { id: child.spanId, depth };
      walk(child, depth + 1);
    }
  };
  walk(span, 0);
  return deepest.id;
}

function childrenIndex(spans: readonly DecodedSpan[]): Map<string, DecodedSpan[]> {
  const out = new Map<string, DecodedSpan[]>();
  for (const span of spans) {
    if (!span.parentSpanId) continue;
    out.set(span.parentSpanId, [...(out.get(span.parentSpanId) ?? []), span]);
  }
  return out;
}

/**
 * The user's request on a run imported from another tool (`lib/health-imports`),
 * whose root span carries it. A log of tool calls has no model call to read the
 * ask from, so the import's tool rows carry it instead. Live exports never set
 * `ratel.import.source`, so their rows are unchanged.
 */
function importedAsk(span: DecodedSpan, byId: ReadonlyMap<string, DecodedSpan>): string | null {
  const root = ancestorsOf(span, byId).find((a) => !a.parentSpanId);
  if (!root || attrString(root.attributes, "ratel.import.source") === undefined) return null;
  return promptOf(root.attributes);
}

/**
 * Every tool-call span in the export as an `invoke_end` / `invoke_error` row.
 * `dimensions` is the export's span dimensions, which ingest derives one time
 * (`lib/otlp/dimensions`): a row takes its `server` from them. They are never
 * derived here: a span they hold no MCP server for takes it from
 * `mcp.server.name` or its `mcp__server__tool` name (AOBS-5). Each row also
 * names its skill. The payload's agent does not depend on the dimensions.
 */
export function deriveToolInvocations(
  spans: readonly DecodedSpan[],
  dimensions: SpanDimensionsById = NO_SPAN_DIMENSIONS,
  receivedAt?: Date,
  /** The project's own session id keys (`sessionOfSpan`). */
  sessionKeys: readonly string[] = [],
): ParsedTraceEvent[] {
  const byId = indexSpans(spans);
  const childrenOf = childrenIndex(spans);
  const out: ParsedTraceEvent[] = [];
  for (const span of spans) {
    const dialect = toolSpanDialect(span);
    if (!dialect || !span.spanId || !span.traceId) continue;
    if (insideAnotherToolSpan(span, byId)) continue;
    const toolId = toolNameOf(span);
    if (!toolId) continue;
    const callSpan = callSpanId(span, byId, childrenOf);
    // The MCP client span under a framework's tool span names the server.
    const server = mcpServerOfCall(dimensions.get(span.spanId), dimensions.get(callSpan));
    const row = toolRow(
      span,
      byId,
      childrenOf,
      dialect,
      toolId,
      callSpan,
      namedAgentOf(span, byId)?.name ?? null,
      server,
      receivedAt,
      sessionKeys,
    );
    out.push({
      ...row,
      server: row.server ?? mcpServerOf(span, toolId),
      skillId: skillNameOf(span),
    });
  }
  return out;
}

function toolRow(
  span: DecodedSpan,
  byId: ReadonlyMap<string, DecodedSpan>,
  childrenOf: ReadonlyMap<string, readonly DecodedSpan[]>,
  dialect: ToolDialect,
  toolId: string,
  callSpan: string,
  agent: string | null,
  server: string | null,
  receivedAt: Date | undefined,
  sessionKeys: readonly string[],
): ParsedTraceEvent {
  // A call can fail without saying so on the span: its result says it instead.
  // Claude Code says it on the child span that ran the tool.
  const executionFailure = claudeCodeFailure(span, childrenOf);
  const errorType = toolErrorType(span) ?? executionFailure?.type ?? resultFailure(span);
  const type = errorType ? "invoke_error" : "invoke_end";
  const session = sessionOfSpan(span, byId, sessionKeys)?.id;
  // The trace's root is this tool call: the trace holds no other one (a
  // nested tool span is the same call). An MCP server that receives no trace
  // context exports every call this way.
  const rootTool = !span.parentSpanId;
  const callId =
    firstString(span.attributes, CALL_ID_KEYS) ??
    (dialect === "mcp" ? attrString(span.attributes, "jsonrpc.request.id") : undefined);
  const startOk = plausibleOccurredAt(span.startUnixMs, receivedAt);
  const tookMs = startOk ? Math.max(0, Math.round(span.endUnixMs - span.startUnixMs)) : null;
  const empty = errorType ? null : resultEmpty(span);
  const hiddenError = errorType ? null : resultError(span);
  const errorText = errorType ? (toolErrorText(span) ?? executionFailure?.text ?? null) : null;
  const argHash = argumentHash(span);
  const sentArgHash = sentArgumentHash(span);
  const ask = importedAsk(span, byId);
  return {
    ingestSource: "otlp",
    clientEventId: `otlp:tool:${span.traceId}:${callSpan}`,
    eventId: null,
    sourceId: cutText(attrString(span.resourceAttributes, "service.name"), MAX_ID),
    invocationId: cutText(callId ?? span.spanId, MAX_ID),
    turnId: null,
    traceId: span.traceId,
    spanId: span.spanId,
    type,
    schemaVersion: 1,
    sessionId: session ?? span.traceId.slice(0, MAX_ID),
    occurredAt: startOk ?? receivedAt ?? new Date(),
    toolId,
    skillId: null,
    query: null,
    origin: null,
    tookMs: tookMs !== null && tookMs <= 2_147_483_647 ? tookMs : null,
    errorMessage: errorType,
    topK: null,
    hitCount: null,
    // The MCP server the call reached or, on the server's own span, the server (RC-808).
    server,
    searchId: null,
    correlationId: null,
    catalogVersion: null,
    harness: null,
    environment: null,
    endUserId: cutText(resolveUp(span, byId, USER_KEYS), MAX_ID),
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
    payload: {
      type,
      tool_id: toolId,
      derived_from: "otlp",
      dialect,
      has_session: session !== undefined,
      ...(rootTool ? { root_tool: true } : {}),
      ...(agent ? { agent } : {}),
      ...(errorType ? { error_type: errorType } : {}),
      ...(errorText ? { error_text: errorText } : {}),
      ...(empty !== null ? { result_empty: empty } : {}),
      ...(!errorType && resultSaysNoSuchTool(span) ? { result_no_such_tool: true } : {}),
      ...(hiddenError ? { result_error: hiddenError } : {}),
      ...(argHash ? { arg_hash: argHash } : {}),
      ...(sentArgHash ? { sent_arg_hash: sentArgHash } : {}),
      ...(tookMs !== null ? { took_ms: tookMs } : {}),
      ...(ask ? { prompt: ask } : {}),
    },
    hits: [],
  };
}
