import type { StoredSpanEvent } from "@/lib/ingest/otlp/span-events";

/**
 * The error a failed span reported, derived from the same places its inspector and the MCP
 * `get_span` read: the span's own error attributes, the OTLP status message it was stored with,
 * and an `exception` span event (its attributes or direct span attributes). Null when the span
 * did not fail; a failed span with no exported detail has all fields null.
 */

export interface SpanErrorDetail {
  type: string | null;
  message: string | null;
  stacktrace: string | null;
  /** The span has a message or a stack trace that this reader may not read. */
  withheld?: true;
}

/**
 * Shown for a failed span with no stored error type, message or stack trace: its exporter sent
 * none, or the span was stored before they were kept.
 */
export const NO_ERROR_DETAIL_TEXT = "No error detail is stored for this step";
/** Shown in place of a message or a stack trace that the reader may not read. */
export const ERROR_TEXT_WITHHELD =
  "The error message is not shown: content reading is off in project Settings, or the setting could not be read";

export interface ErrorDetailSpan {
  statusCode: number;
  statusMessage?: string | null;
  attributes: Readonly<Record<string, unknown>>;
  events?: readonly StoredSpanEvent[] | null;
}

/** The span attributes that hold an error's text, beside the status message and the events. */
const ERROR_TEXT_KEYS: ReadonlySet<string> = new Set([
  "error.message",
  "exception.message",
  "exception.stacktrace",
]);
const EXCEPTION_TYPE = "exception.type";
const EXCEPTION_MESSAGE = "exception.message";
const EXCEPTION_STACKTRACE = "exception.stacktrace";

export function spanErrorDetail(span: ErrorDetailSpan): SpanErrorDetail | null {
  if (span.statusCode !== 2) return null;
  const type = stringOf(span.attributes, "error.type") ?? exceptionField(span, EXCEPTION_TYPE);
  const message =
    stringOf(span.attributes, "error.message") ??
    nonEmpty(span.statusMessage) ??
    exceptionField(span, EXCEPTION_MESSAGE);
  const stacktrace = exceptionField(span, EXCEPTION_STACKTRACE);
  return { type, message, stacktrace };
}

/** The detail for a reader without content access: the type is a name, the rest is captured text. */
export function withoutErrorText(detail: SpanErrorDetail | null): SpanErrorDetail | null {
  if (!detail || (detail.message === null && detail.stacktrace === null)) return detail;
  return { type: detail.type, message: null, stacktrace: null, withheld: true };
}

/** Attributes without the ones that hold an error's text. */
export function withoutErrorAttributes<T>(attributes: Readonly<Record<string, T>>) {
  return Object.fromEntries(
    Object.entries(attributes).filter(([key]) => !ERROR_TEXT_KEYS.has(key)),
  );
}

/** Whether a failed span's derived detail carries anything to show. */
export function hasErrorDetail(detail: SpanErrorDetail | null | undefined): boolean {
  return Boolean(detail && (detail.type || detail.message || detail.stacktrace || detail.withheld));
}

function exceptionField(span: ErrorDetailSpan, key: string): string | null {
  for (const event of span.events ?? []) {
    if (event.name !== "exception") continue;
    const value = stringOf(event.attributes, key);
    if (value) return value;
  }
  return stringOf(span.attributes, key);
}

function stringOf(attributes: Readonly<Record<string, unknown>>, key: string): string | null {
  const value = attributes[key];
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function nonEmpty(value: string | null | undefined): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}
