import { INVOKE_TOOL_ID, innerToolId } from "@/lib/ingest/gateway-tools";
import { toolName } from "@/lib/readings/trace-signals/hallucinations/action-class";
import {
  type ContentCall,
  leavesOf,
  parsed,
  type TurnContent,
  textOf,
  turnContentOf,
} from "@/lib/readings/trace-signals/hallucinations/content-rules";

/**
 * A trace's conversation from all its model calls (pure). The last one carries the turn: the
 * person's messages, the main agent's calls and the reply. A helper agent the main one hands
 * work to has model calls of its own, and only those carry what its tools returned.
 */

export interface ModelCall {
  messages: unknown;
  output: unknown;
  /** The system prompt, which ingest keeps beside the messages: text, or text blocks. */
  system?: unknown;
}

/** Shorter than this, what an agent said is in a result by chance ("Done.", "Yes."). */
const SAID_MIN = 20;

const plain = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** A result's own words, without its JSON. */
const wordsOf = (result: string): string => {
  const value = parsed(result);
  return plain(value === null ? result : leavesOf(value).join(" "));
};

/** What a cut result ends with, or JSON that stops in the middle. */
const cut = (result: string): boolean => {
  const text = result.trim();
  return (
    /(?:\u2026|\.{3}|truncated\W{0,3})$/i.test(text) ||
    (/^[[{]/.test(text) && parsed(text) === null)
  );
};

interface Message {
  role?: unknown;
  content?: unknown;
  tool_call_id?: unknown;
}

const MEDIA: ReadonlySet<string> = new Set(["image", "file", "audio", "video", "document"]);

const isId = (value: unknown): value is string => typeof value === "string" && value !== "";

/** An image or a file: its text is not captured. */
const hasMedia = (content: unknown): boolean =>
  Array.isArray(content) &&
  content.some(
    (block) => block !== null && typeof block === "object" && MEDIA.has(String(block.type)),
  );

/**
 * Whether something the agent read cannot be: a call that never got a result, a result that names no
 * call, an image or a file. A call with no id is a copy a runtime wrote of another (the tool a gateway call ran).
 */
function isPartial(modelCalls: readonly ModelCall[]): boolean {
  const asked = new Set<string>();
  const answered = new Set<string>();
  for (const { messages, output } of modelCalls)
    for (const message of [messages, output].flat() as (Message | null)[]) {
      if (message?.role !== "assistant" && hasMedia(message?.content)) return true;
      if (message?.role === "tool") {
        if (!isId(message.tool_call_id)) return true;
        answered.add(message.tool_call_id);
      } else if (message?.role === "assistant" && Array.isArray(message.content))
        for (const block of message.content)
          if (block?.type === "tool_call" && isId(block.id)) asked.add(block.id);
    }
  return asked.symmetricDifference(answered).size > 0;
}

/** A call through the gateway under the name of the tool it ran, as the ledger's steps have it. */
function unwrapped(call: ContentCall): ContentCall {
  if (toolName(call.name) !== INVOKE_TOOL_ID || call.args === null || typeof call.args !== "object")
    return call;
  return { ...call, name: innerToolId(call.args as Record<string, unknown>) ?? call.name };
}

/**
 * The content of a trace, its model calls oldest first; null when none holds a message.
 * `returned` leaves out a result that repeats what an agent of the trace said before it: the
 * result of a handoff is the helper's word, and a slip in it is the helper's, not a tool's.
 */
export function traceContentOf(modelCalls: readonly ModelCall[]): TurnContent | null {
  let last: TurnContent | null = null;
  const said: string[] = [];
  // Every agent's: a helper's prompt gives it ids that reach the reply.
  const setups = new Set<string>();
  const returned = new Map<string, ContentCall>();
  for (const { messages, output, system } of modelCalls) {
    const content = turnContentOf(messages, output);
    if (!content) continue;
    last = content;
    for (const text of [textOf(system), content.setup ?? ""]) if (text) setups.add(text);
    for (const call of content.calls) {
      if (call.result === null) continue;
      const key = `${call.name}\u0000${JSON.stringify(call.args)}\u0000${call.result}`;
      if (returned.has(key)) continue;
      const words = wordsOf(call.result);
      if (!said.some((text) => words.includes(text))) returned.set(key, unwrapped(call));
    }
    const reply = plain(turnContentOf([], output)?.reply ?? "");
    if (reply.length >= SAID_MIN) said.push(reply);
  }
  if (!last) return null;
  const partial =
    isPartial(modelCalls) || [...returned.values()].some(({ result }) => cut(result!));
  return {
    ...last,
    ...(setups.size > 0 ? { setup: [...setups].join("\n") } : {}),
    returned: [...returned.values()],
    ...(partial ? { partial } : {}),
  };
}
