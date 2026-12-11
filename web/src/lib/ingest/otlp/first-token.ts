import { attrNumber } from "./anyvalue";
import type { DecodedSpan } from "./types";

/**
 * Time to first token of a streamed model call (RP-1807), in ms from the span's start, or null
 * when the span does not say. Senders report it three ways, read in this order:
 * - `gen_ai.response.time_to_first_chunk`: the GenAI semantic conventions, in seconds;
 * - `ai.response.msToFirstChunk`: the Vercel AI SDK's `doStream` span, in ms;
 * - the AI SDK's `ai.stream.firstChunk` event: its own `ai.response.msToFirstChunk`, else its time.
 */

export const TIME_TO_FIRST_CHUNK_S = "gen_ai.response.time_to_first_chunk";
const AI_SDK_MS_TO_FIRST_CHUNK = "ai.response.msToFirstChunk";
const AI_SDK_FIRST_CHUNK_EVENT = "ai.stream.firstChunk";

export function timeToFirstTokenMs(span: DecodedSpan): number | null {
  const seconds = attrNumber(span.attributes, TIME_TO_FIRST_CHUNK_S);
  if (seconds !== undefined) return validMs(seconds * 1000);
  const ms = attrNumber(span.attributes, AI_SDK_MS_TO_FIRST_CHUNK);
  if (ms !== undefined) return validMs(ms);
  const event = span.events.find(({ name }) => name === AI_SDK_FIRST_CHUNK_EVENT);
  if (!event) return null;
  return validMs(
    attrNumber(event.attributes, AI_SDK_MS_TO_FIRST_CHUNK) ?? event.timeUnixMs - span.startUnixMs,
  );
}

/** A duration a column can hold: finite and not negative. */
function validMs(value: number): number | null {
  return Number.isFinite(value) && value >= 0 ? value : null;
}
