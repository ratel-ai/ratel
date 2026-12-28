import { INVOKE_TOOL_ID, innerToolId } from "@/lib/ingest/gateway-tools";
import { toolName } from "@/lib/readings/trace-signals/hallucinations/action-class";
import {
  type ContentCall,
  leavesOf,
  parsed,
  type TurnContent,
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
}

/** Shorter than this, what an agent said is in a result by chance ("Done.", "Yes."). */
const SAID_MIN = 20;

const plain = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** A result's own words, without its JSON. */
const wordsOf = (result: string): string => {
  const value = parsed(result);
  return plain(value === null ? result : leavesOf(value).join(" "));
};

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
  const returned = new Map<string, ContentCall>();
  for (const { messages, output } of modelCalls) {
    const content = turnContentOf(messages, output);
    if (!content) continue;
    last = content;
    for (const call of content.calls) {
      if (!call.result) continue;
      const key = `${call.name}\u0000${JSON.stringify(call.args)}\u0000${call.result}`;
      if (returned.has(key)) continue;
      const words = wordsOf(call.result);
      if (!said.some((text) => words.includes(text))) returned.set(key, unwrapped(call));
    }
    const reply = plain(turnContentOf([], output)?.reply ?? "");
    if (reply.length >= SAID_MIN) said.push(reply);
  }
  return last && { ...last, returned: [...returned.values()] };
}
