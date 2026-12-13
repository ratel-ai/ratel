import { cutText } from "@/lib/platform/storable";
import { attrScalarText, attrString } from "./anyvalue";
import type { AttrMap, AttrValue, DecodedSpan } from "./types";

/**
 * Priority-ordered attribute reads across the OTel dialects a customer's agent
 * may emit (GenAI semconv, OpenInference, OpenLLMetry, LangSmith, the Vercel AI
 * SDK, MCP). One concept, such as "the conversation this span belongs to", has a
 * different key in each; these helpers read the first key that is present.
 *
 * A project can name its own keys of a concept, which come first (ADR-0026,
 * `lib/ingest/attribute-mappings`).
 *
 * Session and user ids are often set once, on the root span or the resource,
 * so {@link resolveUp} walks span, then its ancestors in the same export, then
 * the resource. Ancestors exported in a later batch are not visible here.
 */

/** The first non-empty string among `keys` on one attribute map. */
export function firstString(map: AttrMap, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = attrString(map, key)?.trim();
    if (value) return value;
  }
  return undefined;
}

/** Index a batch's spans by span id, for ancestor walks. */
export function indexSpans(spans: readonly DecodedSpan[]): ReadonlyMap<string, DecodedSpan> {
  const byId = new Map<string, DecodedSpan>();
  for (const span of spans) if (span.spanId) byId.set(span.spanId, span);
  return byId;
}

/** The span's ancestors in this export, nearest first. Cycle-safe. */
export function ancestorsOf(
  span: DecodedSpan,
  byId: ReadonlyMap<string, DecodedSpan>,
): DecodedSpan[] {
  const out: DecodedSpan[] = [];
  const seen = new Set<string>([span.spanId]);
  let parentId = span.parentSpanId;
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = byId.get(parentId);
    if (!parent) break;
    out.push(parent);
    parentId = parent.parentSpanId;
  }
  return out;
}

/** The first of `keys` found on the span, then its ancestors, then its resource. */
export function resolveUp(
  span: DecodedSpan,
  byId: ReadonlyMap<string, DecodedSpan>,
  keys: readonly string[],
): string | undefined {
  return readUp(span, byId, (map) => firstString(map, keys));
}

/** The first reading of the span's attributes, then its ancestors', then its resource's. */
function readUp(
  span: DecodedSpan,
  byId: ReadonlyMap<string, DecodedSpan>,
  read: (map: AttrMap) => string | undefined,
): string | undefined {
  const own = read(span.attributes);
  if (own) return own;
  for (const ancestor of ancestorsOf(span, byId)) {
    const found = read(ancestor.attributes);
    if (found) return found;
  }
  return read(span.resourceAttributes);
}

/** A JSON-encoded string attribute parsed, or the structured value as-is. */
export function parsedValue(value: AttrValue | undefined): unknown {
  if (typeof value !== "string") return value ?? undefined;
  const trimmed = value.trim();
  if (!trimmed || !'[{"'.includes(trimmed[0])) return value;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

/**
 * Conversation / session id keys, in priority order. `ai.settings.context.*`
 * is the AI SDK 7 runtime context (its `metadata` is gone), and
 * `traceloop.association.properties.*` is OpenLLMetry's
 * `set_association_properties`.
 */
export const SESSION_KEYS = [
  "gen_ai.conversation.id",
  "session.id",
  "langfuse.session.id",
  "ai.telemetry.metadata.sessionId",
  "ai.settings.context.sessionId",
  "traceloop.association.properties.session_id",
  "mastra.metadata.sessionId",
  "gcp.vertex.agent.session_id",
] as const;

/**
 * The MCP transport session, read only when no conversation id is found
 * anywhere up the span: one client connection, so a coarser grouping than a
 * conversation, but the only one an MCP server sees.
 */
export const MCP_SESSION_KEYS = ["mcp.session.id"] as const;

/**
 * Where a session id is read from: groups of keys, best group first. A group is looked for on the
 * span, its ancestors and its resource before the next group is.
 */
export type SessionKeyGroups = readonly (readonly string[])[];
export const SESSION_KEY_GROUPS: SessionKeyGroups = [SESSION_KEYS, MCP_SESSION_KEYS];

/** The bound of a stored session id. */
const MAX_SESSION_ID = 256;

/** The session id of a span, and where it comes from. */
export interface SpanSession {
  id: string;
  /** The place in the project's own keys of the key that gave it; null for a key Ratel knows. */
  keyRank: number | null;
}

/**
 * The session id of a span: the one answer for `otel_spans.session_id` and for every
 * `trace_events` row made of a span. The project's own keys first (ADR-0026), each one in its
 * order, then `keyGroups`. Undefined when the export names none; the caller decides about a
 * stand-in. The session of a whole run is `run-sessions.ts`, which reads the stored answers.
 */
export function sessionOfSpan(
  span: DecodedSpan,
  byId: ReadonlyMap<string, DecodedSpan>,
  projectKeys: readonly string[] = [],
  keyGroups: SessionKeyGroups = SESSION_KEY_GROUPS,
): SpanSession | undefined {
  for (const [keyRank, key] of projectKeys.entries()) {
    const found = readUp(span, byId, (map) => attrScalarText(map, key));
    if (found) return { id: cutText(found, MAX_SESSION_ID), keyRank };
  }
  for (const keys of keyGroups) {
    const found = resolveUp(span, byId, keys);
    if (found) return { id: cutText(found, MAX_SESSION_ID), keyRank: null };
  }
  return undefined;
}

/** End-user id keys, in priority order. Mastra's resource id is its user. */
export const USER_KEYS = [
  "user.id",
  "enduser.id",
  "langfuse.user.id",
  "ai.telemetry.metadata.userId",
  "ai.settings.context.userId",
  "traceloop.association.properties.user_id",
  "mastra.metadata.userId",
  "mastra.metadata.resourceId",
] as const;

/** Agent-name keys, in priority order. */
export const AGENT_KEYS = ["gen_ai.agent.name", "gen_ai.agent.id", "agent.name"] as const;
