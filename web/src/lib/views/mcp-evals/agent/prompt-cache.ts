import type { AgentMessage, AgentRequest } from "./claude";

/** Ends a cached prefix. It lives 5 minutes from its last use, and a write costs 1.25 times the input. */
const MARKER = { cache_control: { type: "ephemeral" } } as const;

/**
 * The request with its cache markers: Claude caches the tools, the system prompt and the messages
 * up to each one. The text that the model gets does not change. Three of the four markers that a
 * request may have, as the project agent has them (`agents/runtime/model.ts`):
 * - the system prompt: the tools come before it, so each run on the same server can read both;
 * - the message before the last answer, where the step before this one ended. Claude looks back at
 *   most 20 positions from a marker, so this one finds that end however much the step added;
 * - the last message, for the next step to read.
 */
export function cachedPrompt(request: AgentRequest): AgentRequest {
  const { system, messages } = request;
  const lastAnswer = messages.findLastIndex(({ role }) => role === "assistant");
  const marked = new Set([lastAnswer - 1, messages.length - 1]);
  return {
    ...request,
    ...(typeof system === "string" ? { system: [{ type: "text", text: system, ...MARKER }] } : {}),
    messages: messages.map((message, index) => (marked.has(index) ? endsPrefix(message) : message)),
  };
}

function endsPrefix({ role, content }: AgentMessage): AgentMessage {
  if (typeof content === "string") {
    return { role, content: [{ type: "text", text: content, ...MARKER }] };
  }
  const last = content.at(-1);
  // Not each block takes a marker: a thinking block does not.
  if (last?.type !== "tool_result" && last?.type !== "text") return { role, content };
  return { role, content: [...content.slice(0, -1), { ...last, ...MARKER }] };
}
