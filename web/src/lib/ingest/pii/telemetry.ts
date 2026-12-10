import { MCP_SESSION_KEYS, SESSION_KEYS, USER_KEYS } from "@/lib/ingest/otlp/attr-resolve";
import type { AttrMap, DecodedSpan } from "@/lib/ingest/otlp/types";
import { type Collector, createCollector } from "@/lib/ingest/pii/collect";
import {
  type RedactionOutcome,
  type RedactOptions,
  redactCollected,
} from "@/lib/ingest/pii/redact";
import type { PiiPolicy } from "@/lib/ingest/pii/types";

/**
 * Redaction of the three things ingest stores: spans, log records and runtime events. Each
 * function changes what it is given in place, before any row is built from it, so no table, no
 * summary and no reader of the store sees the original.
 */

/** How many values of a span were masked. A count: no value and no type. */
export const PII_REDACTED_KEY = "ratel.pii.redacted";

/**
 * Session and end-user ids. Sessions and users are grouped by these, so a personal value there
 * (an email as the user id) becomes one long hashed token in every mask style: the same person is
 * still the same person, and nobody reads who.
 */
const IDENTITY_KEYS: ReadonlySet<string> = new Set<string>([
  ...SESSION_KEYS,
  ...MCP_SESSION_KEYS,
  ...USER_KEYS,
]);

function identities(collector: Collector<unknown>, attributes: Record<string, unknown>): void {
  for (const key of IDENTITY_KEYS) {
    const value = attributes[key];
    if (typeof value !== "string") continue;
    collector.text(
      value,
      (text) => {
        attributes[key] = text;
      },
      { key, topLevel: true, identity: true },
    );
  }
}

function attributesOf(collector: Collector<unknown>, attributes: Record<string, unknown>): void {
  identities(collector, attributes);
  collector.map(attributes, { skip: IDENTITY_KEYS });
}

/**
 * Every text of a batch of spans: the name, the attributes under every name (the canonical keys
 * and the vendor keys they were copied from), the span events, the links and the resource.
 * Sets `ratel.pii.redacted` on each span that changed.
 */
export async function redactSpans(
  spans: readonly DecodedSpan[],
  policy: PiiPolicy,
  options: RedactOptions = {},
): Promise<RedactionOutcome> {
  const collector = createCollector<DecodedSpan>();
  // The spans of one resource share its attributes: they are read once.
  const resources = new Set<AttrMap>();
  for (const span of spans) {
    collector.owner(span);
    collector.text(span.name, (text) => {
      span.name = text;
    });
    attributesOf(collector, span.attributes);
    for (const event of span.events) collector.map(event.attributes);
    for (const link of span.links ?? []) collector.map(link.attributes);
    if (!resources.has(span.resourceAttributes)) {
      resources.add(span.resourceAttributes);
      attributesOf(collector, span.resourceAttributes);
    }
  }
  const outcome = await redactCollected(collector, policy, options);
  for (const [span, count] of collector.finish()) span.attributes[PII_REDACTED_KEY] = count;
  return outcome;
}

/** What a stored log record holds of what was sent: its body and its attributes. */
export interface RedactableLogRow {
  body: unknown;
  attributes: Record<string, unknown>;
}

/**
 * The body and the attributes of log rows. A row's id is made before this from what was sent, so
 * a record that is delivered again is still the same row.
 */
export async function redactLogRows(
  rows: readonly RedactableLogRow[],
  policy: PiiPolicy,
  options: RedactOptions = {},
): Promise<RedactionOutcome> {
  const collector = createCollector<RedactableLogRow>();
  for (const row of rows) {
    collector.owner(row);
    collector.value(row.body, (value) => {
      row.body = value;
    });
    attributesOf(collector, row.attributes);
  }
  const outcome = await redactCollected(collector, policy, options);
  collector.finish();
  return outcome;
}

/** The fields of a runtime event that hold what a person wrote or what a tool answered. */
export interface RedactableRuntimeEvent {
  query: string | null;
  errorMessage: string | null;
  payload: Record<string, unknown>;
  sessionId: string;
  endUserId: string | null;
}

export async function redactRuntimeEvents(
  events: readonly RedactableRuntimeEvent[],
  policy: PiiPolicy,
  options: RedactOptions = {},
): Promise<RedactionOutcome> {
  const collector = createCollector<RedactableRuntimeEvent>();
  for (const event of events) {
    collector.owner(event);
    if (event.query !== null) {
      collector.text(event.query, (text) => {
        event.query = text;
      });
    }
    if (event.errorMessage !== null) {
      collector.text(event.errorMessage, (text) => {
        event.errorMessage = text;
      });
    }
    collector.value(event.payload, (value) => {
      event.payload = value as Record<string, unknown>;
    });
    collector.text(
      event.sessionId,
      (text) => {
        event.sessionId = text;
      },
      { key: "session.id", topLevel: true, identity: true },
    );
    if (event.endUserId !== null) {
      collector.text(
        event.endUserId,
        (text) => {
          event.endUserId = text;
        },
        { key: "user.id", topLevel: true, identity: true },
      );
    }
  }
  const outcome = await redactCollected(collector, policy, options);
  collector.finish();
  return outcome;
}
