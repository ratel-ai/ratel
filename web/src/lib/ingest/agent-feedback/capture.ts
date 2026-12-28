import { firstString } from "@/lib/ingest/otlp/attr-resolve";
import { GEN_AI } from "@/lib/ingest/otlp/constants";
import { ARGUMENT_KEYS, CALL_ID_KEYS } from "@/lib/ingest/otlp/derive-tools";
import { toolNameOf, toolSpanDialect } from "@/lib/ingest/otlp/span-facts";
import type { AttrMap, DecodedSpan } from "@/lib/ingest/otlp/types";
import { feedbackCallOf, mayBeFeedback, recordOf } from "./calls";

/**
 * The arguments of feedback calls that a span row would lose. A row keeps the arguments of an
 * `execute_tool` span under their `gen_ai` key; the other tracers write them under keys of their
 * own, which a row drops. For a feedback call, and for no other call, they are kept here under the
 * `gen_ai` keys.
 */

/** Beside the keys of the health bridge, LangSmith's: its OTel exporter writes a run's inputs here. */
const FEEDBACK_ARGUMENT_KEYS = [...ARGUMENT_KEYS, GEN_AI.legacyPrompt] as const;

/**
 * The attributes to add to the row of each feedback call, by span id. Call it after the PII
 * redaction: it copies what the span holds. A span that already has the `gen_ai` keys adds nothing
 * new.
 */
export function feedbackAttributes(spans: readonly DecodedSpan[]): Map<string, AttrMap> {
  const out = new Map<string, AttrMap>();
  for (const span of spans) {
    if (toolSpanDialect(span) === null) continue;
    const tool = toolNameOf(span) ?? span.name;
    if (!mayBeFeedback(tool)) continue;
    const args = argumentsOf(span);
    if (!feedbackCallOf(tool, args)) continue;
    const callId = firstString(span.attributes, CALL_ID_KEYS);
    out.set(span.spanId, {
      [GEN_AI.toolName]: tool,
      ...(args === undefined ? {} : { [GEN_AI.toolCallArguments]: args }),
      ...(callId === undefined ? {} : { [GEN_AI.toolCallId]: callId }),
    });
  }
  return out;
}

/** The call's arguments as JSON text, without the envelope of the tracer. */
function argumentsOf(span: DecodedSpan): string | undefined {
  for (const key of FEEDBACK_ARGUMENT_KEYS) {
    const raw = span.attributes[key];
    if (raw === undefined || raw === null || raw === "") continue;
    const text = typeof raw === "string" ? raw : JSON.stringify(raw);
    if (key === GEN_AI.toolCallArguments) return text;
    const inner = unwrapped(recordOf(text));
    return inner ? JSON.stringify(inner) : text;
  }
  return undefined;
}

/**
 * The tool's own arguments inside what a tracer recorded of the call: OpenLLMetry's decorator
 * writes `{ args, kwargs }` and its LangChain tracer `{ input_str, inputs }`; LangChain runs write
 * `{ input }`. Null: no envelope.
 */
function unwrapped(value: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!value) return null;
  const args = Array.isArray(value.args) && value.args.length === 1 ? value.args[0] : null;
  for (const inner of [value.kwargs, value.inputs, value.input, value.input_str, args]) {
    const found = recordOf(inner);
    if (found && Object.keys(found).length > 0) return found;
  }
  return null;
}
