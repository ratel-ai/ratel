import type { NewOtelSpan } from "@/lib/ingest/otlp/schema";
import { redactErrorText } from "@/lib/ingest/otlp-raw/redact";
import { type BatchPrices, costFor, PRICES_UNKNOWN } from "@/lib/ingest/pricing";
import { customAttributes, isContentNamedKey } from "@/lib/ingest/properties/keys";
import { deterministicEventId, MAX_QUERY } from "@/lib/ingest/trace-events/parse";
import { cutText } from "@/lib/platform/storable";
import { isInvokeSpan } from "./agent-run-span";
import { attrNumber, attrString } from "./anyvalue";
import { indexSpans, resolveUp, sessionOfSpan, USER_KEYS } from "./attr-resolve";
import { GEN_AI, RATEL, RATEL_EXPERIMENT, RATEL_SEARCH } from "./constants";
import { isContentFreeAttributeKey } from "./content-keys";
import {
  type DetectSource,
  type McpRole,
  NO_DIMENSIONS,
  NO_SPAN_DIMENSIONS,
  type SpanDimensionsById,
} from "./dimensions";
import { emitterCostUsd } from "./emitter-cost";
import { timeToFirstTokenMs } from "./first-token";
import { type AgentSpanDedupe, isAnchor, isDedupedAgentSpan, isExecuteTool } from "./group";
import { callTime } from "./reconstruct";
import {
  type StoredSpanEvent,
  type StoredSpanLink,
  storedSpanEvents,
  storedSpanLinks,
} from "./span-events";
import { isOwnDecisionSpan } from "./step-kind";
import type { AttrMap, DecodedSpan } from "./types";

export type SpanClass = "llm_call" | "tool" | "ratel_search" | "other";

export interface OtelSpanRow {
  id: string;
  projectId: string;
  traceId: string;
  spanId: string;
  eventId: string | null;
  sourceId: string | null;
  parentSpanId: string | null;
  name: string;
  kind: number;
  spanClass: SpanClass;
  startedAt: Date;
  endedAt: Date;
  durationMs: number;
  statusCode: number;
  /** The OTLP span status message, bounded and without URL credentials; null when absent. */
  statusMessage: string | null;
  serviceName: string | null;
  scopeName: string | null;
  operationName: string | null;
  providerName: string | null;
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedTokens: number | null;
  reasoningTokens: number | null;
  costUsd: string | null;
  /** Time to first token of a streamed model call (RP-1807); null on other spans or when unsaid. */
  ttftMs: number | null;
  searchOrigin: string | null;
  searchTarget: string | null;
  searchQuery: string | null;
  searchTopK: number | null;
  searchHitCount: number | null;
  experimentName: string | null;
  experimentArm: string | null;
  experimentRole: string | null;
  experimentAttrs: Record<string, unknown>;
  attributes: Record<string, unknown>;
  attrsTruncated: boolean;
  /** Entity dimensions (RC-772), from `lib/otlp/dimensions`. */
  agentKey: string | null;
  agentSource: DetectSource | null;
  callerAgentKey: string | null;
  mcpServer: string | null;
  mcpServerSource: DetectSource | null;
  mcpRole: McpRole | null;
  mcpSessionId: string | null;
  /** The MCP client of a provided call (`claude-code`); null on other spans. */
  mcpClient: string | null;
  /** The conversation and the end user (RTL-321), with the `trace_events` values; null when the export has none. */
  sessionId: string | null;
  /** The place in the project's own mapping of the key that gave `sessionId` (ADR-0026); null for another key. */
  sessionKeyRank: number | null;
  endUserId: string | null;
  /** The span's events and links (AOBS-7); null when it has none or they are not stored. */
  events: StoredSpanEvent[] | null;
  links: StoredSpanLink[] | null;
  /** The values of the project's indexed trace properties (RTL-395); null when it has none. */
  properties: Record<string, string> | null;
}

/** The bound of a row's `attributes`, as JSON text. */
export const MAX_ATTRIBUTE_BYTES = 16 * 1024;
const MAX_METADATA_BYTES = 1024;
const MAX_DATE_MS = 8_640_000_000_000_000;
const TRACE_ID_PATTERN = /^[0-9a-f]{32}$/i;
const SPAN_ID_PATTERN = /^[0-9a-f]{16}$/i;
const ZERO_SPAN_ID = "0000000000000000";
const MCP_SESSION_ID_KEY = "mcp.session.id";
/** The bound of an end-user id, the one the `trace_events` rows use. */
const MAX_ID = 256;
/** The keys a tool span keeps, in the order the size bound keeps them. */
const TOOL_CONTENT_KEYS = [
  MCP_SESSION_ID_KEY,
  GEN_AI.toolCallArguments,
  GEN_AI.toolCallResult,
] as const;
/**
 * Resource keys a span row keeps: the environment facet in `lib/traces/queries.ts` reads them from `attributes`.
 * The legacy `deployment.environment` is kept only without the `.name` key.
 */
const ENVIRONMENT_KEY = "deployment.environment.name";
const LEGACY_ENVIRONMENT_KEY = "deployment.environment";
const SERVICE_VERSION_KEY = "service.version";
/**
 * The commit that produced the span (OpenTelemetry's VCS convention), which the SDKs set on the
 * span or on the resource. The repositories module reads it from `attributes` (`trace_commits`).
 */
const COMMIT_KEY = "vcs.ref.head.revision";
/**
 * The other keys that tell which release ran (RAT-2203): the repository, the branch, the deployment
 * and the service namespace, which picks a monorepo's `<namespace>@1.2.3` tag. Kept before the
 * customer's own keys, so the size bound never drops them.
 */
const RELEASE_KEYS = [
  "vcs.repository.name",
  "vcs.ref.head.name",
  "deployment.id",
  "service.namespace",
] as const;

export interface OtelSpanRowOptions {
  /** The project's price book (RC-482); absent, the current built-in prices; unknown, no cost. */
  prices?: BatchPrices;
  /** When a queued export arrived: the day of the price of a call with a broken clock. Absent, now. */
  receivedAt?: Date;
  /**
   * The export's span dimensions, which ingest derives one time
   * (`lib/otlp/dimensions`). They are never derived here: without them, or for
   * a span they do not hold, the row's dimension columns are null.
   */
  dimensions?: SpanDimensionsById;
  /** Each span's trace property values, by span id (`lib/ingest/properties`). Absent, none. */
  properties?: ReadonlyMap<string, Readonly<Record<string, string>>>;
  /** The project's own session id keys (`sessionOfSpan`). Absent, none. */
  sessionKeys?: readonly string[];
  /**
   * The prompt version each model call ran, inferred from its system text at ingest
   * (`lib/ingest/prompt-match`): content-free attributes, by span id. Absent, none.
   */
  promptMatches?: ReadonlyMap<string, AttrMap>;
}

export function toOtelSpanRows(
  projectId: string,
  spans: DecodedSpan[],
  dedupe?: AgentSpanDedupe,
  options: OtelSpanRowOptions = {},
): OtelSpanRow[] {
  const normalizedSpans = spans.map(normalizeParentSpanId);
  const dimensions = options.dimensions ?? NO_SPAN_DIMENSIONS;
  const byId = indexSpans(normalizedSpans);
  return normalizedSpans.filter(isPersistableSpan).map((span) => {
    let scalarTruncated = false;
    // A deduped agent span stores no usage or cost, so every SUM over
    // otel_spans counts the run once; its raw usage stays in `attributes`.
    const deduped = isDedupedAgentSpan(span, dedupe);
    const spanClass = deduped ? "other" : classifySpan(span);
    const operation = attrString(span.attributes, GEN_AI.operationName);
    // Nor does a decision: what it reports is not the run's model usage.
    const uncounted =
      deduped || (spanClass === "other" && isOwnDecisionSpan(span.attributes, operation));
    const usage = (key: string): number | null =>
      uncounted ? null : intColumn(attrNumber(span.attributes, key));
    const text = (
      value: string | null | undefined,
      maxBytes = MAX_METADATA_BYTES,
    ): string | null => {
      if (value == null) return null;
      const bounded = boundedString(value, maxBytes);
      scalarTruncated ||= bounded.truncated;
      return bounded.value;
    };

    const name = text(span.name) ?? "";
    const serviceName = text(attrString(span.resourceAttributes, "service.name"));
    const eventId = text(attrString(span.attributes, RATEL.eventId));
    const scopeName = text(span.scopeName);
    const operationName = text(operation);
    const providerName = text(attrString(span.attributes, GEN_AI.providerName));
    const model = text(
      attrString(span.attributes, GEN_AI.responseModel) ??
        attrString(span.attributes, GEN_AI.requestModel),
    );
    const searchOrigin = text(attrString(span.attributes, RATEL.origin));
    const searchTarget = text(attrString(span.attributes, RATEL.searchTarget));
    const searchQuery = text(attrString(span.attributes, RATEL.searchQuery), MAX_QUERY);
    const experimentName = text(attrString(span.attributes, RATEL_EXPERIMENT.id));
    const experimentArm = text(attrString(span.attributes, RATEL_EXPERIMENT.arm));
    const experimentRole = text(attrString(span.attributes, RATEL_EXPERIMENT.role));
    const inputTokens = usage(GEN_AI.usageInputTokens);
    const outputTokens = usage(GEN_AI.usageOutputTokens);
    const cachedTokens = usage(GEN_AI.usageCacheRead);
    const hasCostUsage = inputTokens !== null || outputTokens !== null;
    // The book first; a call it has no price for takes the emitter's own
    // cost (AOBS-3). Only a span with token usage:
    // a run total on an agent root would count its calls twice.
    const cost =
      options.prices === PRICES_UNKNOWN || !hasCostUsage
        ? null
        : (costFor(
            model,
            {
              input_tokens: inputTokens,
              output_tokens: outputTokens,
              cached_tokens: cachedTokens,
              cache_write_tokens: intColumn(attrNumber(span.attributes, GEN_AI.usageCacheCreation)),
            },
            options.prices,
            callTime(span.startUnixMs, options.receivedAt),
          ) ?? emitterCostUsd(span.attributes));
    const custom = spanCustomAttributes(span);
    const retained = retainedAttributes(
      span.attributes,
      { ...environmentAttributes(span), ...options.promptMatches?.get(span.spanId) },
      keptContent(span),
      custom.attributes,
    );
    const experiment = experimentAttributes(span);
    const entity = dimensions.get(span.spanId) ?? NO_DIMENSIONS;
    // Each span's events and links (AOBS-7).
    const events = storedSpanEvents(span);
    const links = storedSpanLinks(span);

    return {
      id: otelSpanRowId(projectId, span),
      projectId,
      traceId: span.traceId,
      spanId: span.spanId,
      eventId,
      sourceId: serviceName,
      parentSpanId: span.parentSpanId,
      name,
      kind: intColumn(span.kind) ?? 0,
      startedAt: new Date(span.startUnixMs),
      endedAt: new Date(span.endUnixMs),
      durationMs: Math.max(0, span.endUnixMs - span.startUnixMs),
      statusCode: intColumn(span.statusCode) ?? 0,
      statusMessage: text(span.statusMessage && redactErrorText(span.statusMessage)),
      serviceName,
      scopeName,
      spanClass,
      operationName,
      providerName,
      model,
      inputTokens,
      outputTokens,
      cachedTokens,
      reasoningTokens: usage(GEN_AI.usageReasoning),
      costUsd: cost?.toString() ?? null,
      ttftMs: spanClass === "llm_call" ? timeToFirstTokenMs(span) : null,
      searchOrigin,
      searchTarget,
      searchQuery,
      searchTopK: intColumn(attrNumber(span.attributes, RATEL.searchTopK)),
      searchHitCount: intColumn(attrNumber(span.attributes, RATEL.searchHitCount)),
      experimentName,
      experimentArm,
      experimentRole,
      experimentAttrs: experiment.attributes,
      attributes: retained.attributes,
      attrsTruncated:
        scalarTruncated ||
        retained.truncated ||
        custom.truncated ||
        experiment.truncated ||
        events.truncated ||
        links.truncated,
      agentKey: entity.agentKey,
      agentSource: entity.agentSource,
      callerAgentKey: entity.callerAgentKey,
      mcpServer: entity.mcpServer,
      mcpServerSource: entity.mcpServerSource,
      mcpRole: entity.mcpRole,
      mcpSessionId: entity.mcpSessionId,
      mcpClient: entity.mcpClient,
      ...sessionAndUser(span, byId, options.sessionKeys),
      events: events.value,
      links: links.value,
      properties: propertiesOf(options.properties, span.spanId),
    } satisfies NewOtelSpan;
  });
}

/**
 * The span's session and end user, read as the `trace_events` rows read them:
 * a key of the project's own mapping, else a conversation id, else the MCP
 * transport session, up the span's ancestors and resource. No trace id
 * stand-in: null when none.
 */
function sessionAndUser(
  span: DecodedSpan,
  byId: ReadonlyMap<string, DecodedSpan>,
  sessionKeys?: readonly string[],
): Pick<OtelSpanRow, "sessionId" | "sessionKeyRank" | "endUserId"> {
  const session = sessionOfSpan(span, byId, sessionKeys);
  return {
    sessionId: session?.id ?? null,
    sessionKeyRank: session?.keyRank ?? null,
    endUserId: cutText(resolveUp(span, byId, USER_KEYS), MAX_ID),
  };
}

/** The span's trace property values; null when it has none. */
function propertiesOf(
  values: OtelSpanRowOptions["properties"],
  spanId: string,
): Record<string, string> | null {
  const own = values?.get(spanId);
  return own ? { ...own } : null;
}

/**
 * The content keys a row keeps: an agent root's ask (RC-740), or an
 * `execute_tool` span's MCP session id, tool arguments and result (RC-725).
 * Tool-only traces make no `events` row, so the `otel_spans` row is the one
 * place they can stay.
 */
function keptContent(span: DecodedSpan): AttrMap {
  if (isAgentAskRoot(span))
    return { [GEN_AI.inputMessages]: span.attributes[GEN_AI.inputMessages]! };
  if (!isExecuteTool(span)) return {};
  const out: AttrMap = {};
  for (const key of TOOL_CONTENT_KEYS) {
    const value = span.attributes[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/**
 * A top-level agent or workflow run (`invoke_*`) that carries its ask as
 * `gen_ai.input.messages` (Ratel's own backend jobs, RC-722). Its row keeps the
 * ask (RC-740). Model calls keep their content in `events.payload`; this root
 * has no event, so its row is the one place the ask can stay.
 */
function isAgentAskRoot(span: DecodedSpan): boolean {
  const parent = span.parentSpanId;
  return (
    (parent === null || parent === ZERO_SPAN_ID) &&
    isInvokeSpan(span.attributes) &&
    typeof span.attributes[GEN_AI.inputMessages] === "string"
  );
}

function normalizeParentSpanId(span: DecodedSpan): DecodedSpan {
  return span.parentSpanId === ZERO_SPAN_ID ? { ...span, parentSpanId: null } : span;
}

/** The id of a span's row: storage dedupes a resent span by it. */
export function otelSpanRowId(
  projectId: string,
  span: Pick<DecodedSpan, "traceId" | "spanId">,
): string {
  return deterministicEventId(projectId, `span:${span.traceId}:${span.spanId}`);
}

function isPersistableSpan(span: DecodedSpan): boolean {
  return (
    isValidTraceId(span.traceId) &&
    isValidSpanId(span.spanId) &&
    (span.parentSpanId === null || isValidSpanId(span.parentSpanId)) &&
    isValidTimestamp(span.startUnixMs) &&
    isValidTimestamp(span.endUnixMs)
  );
}

function isValidTraceId(value: string): boolean {
  return TRACE_ID_PATTERN.test(value) && !/^0+$/.test(value);
}

function isValidSpanId(value: string): boolean {
  return SPAN_ID_PATTERN.test(value) && !/^0+$/.test(value);
}

function isValidTimestamp(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= MAX_DATE_MS;
}

function classifySpan(span: DecodedSpan): SpanClass {
  if (isExecuteTool(span)) return "tool";
  if (span.name === RATEL_SEARCH) return "ratel_search";
  if (isAnchor(span)) return "llm_call";
  return "other";
}

function intColumn(value: number | undefined): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  const integer = Math.trunc(value);
  return integer >= 0 && integer <= 2_147_483_647 ? integer : null;
}

function experimentAttributes(span: DecodedSpan): {
  attributes: AttrMap;
  truncated: boolean;
} {
  return boundedAttributes(
    Object.fromEntries(
      Object.entries(span.attributes).filter(([key]) => key.startsWith(RATEL_EXPERIMENT.prefix)),
    ),
  );
}

/**
 * The span's own keys of the sender over its resource's (RTL-1775), the span's value winning.
 * Content-named keys go last, so the size bound drops them before the sender's other keys.
 */
function spanCustomAttributes(span: DecodedSpan): { attributes: AttrMap; truncated: boolean } {
  const resource = customAttributes(span.resourceAttributes);
  const own = customAttributes(span.attributes);
  const merged: AttrMap = { ...resource.attributes, ...own.attributes };
  const plain: AttrMap = {};
  const content: AttrMap = {};
  for (const [key, value] of Object.entries(merged))
    (isContentNamedKey(key) ? content : plain)[key] = value;
  return {
    attributes: { ...plain, ...content },
    truncated: resource.truncated || own.truncated,
  };
}

function stripContentAttributes(attributes: AttrMap): AttrMap {
  return Object.fromEntries(
    Object.entries(attributes).filter(([key]) => isContentFreeAttributeKey(key)),
  );
}

/**
 * The environment, service version, commit and the other release keys, a span attribute winning
 * over the resource's.
 */
function environmentAttributes(span: DecodedSpan): AttrMap {
  const read = (key: string) =>
    attrString(span.attributes, key) ?? attrString(span.resourceAttributes, key);
  const out: AttrMap = {};
  const environment = read(ENVIRONMENT_KEY);
  const legacy = environment === undefined ? read(LEGACY_ENVIRONMENT_KEY) : undefined;
  const version = read(SERVICE_VERSION_KEY);
  if (environment !== undefined) out[ENVIRONMENT_KEY] = environment;
  if (legacy !== undefined) out[LEGACY_ENVIRONMENT_KEY] = legacy;
  if (version !== undefined) out[SERVICE_VERSION_KEY] = version;
  const commit = read(COMMIT_KEY);
  if (commit !== undefined) out[COMMIT_KEY] = commit;
  for (const key of RELEASE_KEYS) {
    const value = read(key);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/**
 * `extra` goes first, so the size bound drops span attributes before it.
 * `content` (an agent root's kept ask, a tool span's kept session and
 * payloads) comes next: content too big for the bound is dropped before any
 * content-free key, and a tool result before its arguments. `custom` (the
 * customer's own keys, RTL-1775) goes last: the bound drops them first.
 */
function retainedAttributes(
  attributes: AttrMap,
  extra: AttrMap,
  content: AttrMap,
  custom: AttrMap,
): {
  attributes: AttrMap;
  truncated: boolean;
} {
  return boundedAttributes({
    ...extra,
    ...stripContentAttributes(attributes),
    ...content,
    ...custom,
  });
}

function boundedAttributes(attributes: AttrMap): {
  attributes: AttrMap;
  truncated: boolean;
} {
  const retained: AttrMap = {};
  let retainedCount = 0;
  let retainedBytes = 2; // Opening and closing braces.
  let truncated = false;
  for (const [key, value] of Object.entries(attributes)) {
    const serializedValue = JSON.stringify(value);
    if (serializedValue === undefined) {
      truncated = true;
      continue;
    }
    const entryBytes =
      (retainedCount > 0 ? 1 : 0) +
      Buffer.byteLength(JSON.stringify(key), "utf8") +
      1 +
      Buffer.byteLength(serializedValue, "utf8");
    if (retainedBytes + entryBytes <= MAX_ATTRIBUTE_BYTES) {
      retained[key] = value;
      retainedCount += 1;
      retainedBytes += entryBytes;
    } else {
      truncated = true;
    }
  }
  return { attributes: retained, truncated };
}

function boundedString(value: string, maxBytes: number): { value: string; truncated: boolean } {
  const encoded = Buffer.from(value, "utf8");
  if (encoded.byteLength <= maxBytes) {
    return { value, truncated: false };
  }

  let end = maxBytes;
  while (end > 0 && (encoded[end] & 0xc0) === 0x80) end -= 1;
  return {
    value: encoded.subarray(0, end).toString("utf8"),
    truncated: true,
  };
}
