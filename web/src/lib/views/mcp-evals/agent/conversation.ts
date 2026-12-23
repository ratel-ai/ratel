import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";

/**
 * The input of a row as a conversation. A person writes a text. A row from a trace can have an
 * object, with its earlier turns as `messages` (`evals/domain/case.ts`, `runInputOf`).
 */
const turnsSchema = z.array(z.object({ role: z.string(), content: z.string().min(1) }));
/** The fields of an object that hold the request, in order. */
const REQUEST_FIELDS = ["value", "message", "input", "prompt", "query", "text"] as const;

export function conversationOf(input: unknown): Anthropic.MessageParam[] {
  const request = { role: "user" as const, content: requestOf(input) };
  const earlier = isRecord(input) ? turnsSchema.safeParse(input.messages) : null;
  if (!earlier?.success) return [request];
  // Only these two speak to the agent. The text of a tool or of a system must not become the user's.
  const turns = earlier.data.flatMap(({ role, content }): Anthropic.MessageParam[] =>
    role === "assistant" || role === "user" ? [{ role, content }] : [],
  );
  // The API starts with a message of the user.
  const first = turns.findIndex(({ role }) => role === "user");
  return first === -1 ? [request] : [...turns.slice(first), request];
}

/** Whether the row has a request for the agent. */
export function hasRequest(input: unknown): boolean {
  return requestOf(input).trim() !== "";
}

function requestOf(input: unknown): string {
  if (typeof input === "string") return input;
  if (!isRecord(input)) return input === null || input === undefined ? "" : JSON.stringify(input);
  const field = REQUEST_FIELDS.find((name) => typeof input[name] === "string");
  if (field) return String(input[field]);
  const { messages: _, ...rest } = input;
  return Object.keys(rest).length === 0 ? "" : JSON.stringify(rest);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
