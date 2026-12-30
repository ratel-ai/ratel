import type { Config } from "@/config";
import type {
  ChatMessage,
  ChatReply,
  ChatRequest,
  ChatTool,
  ModelUsage,
  TextReply,
  TextRequest,
} from "@/lib/contracts/models";
import type { ContentPart, ModelCallContent } from "@/lib/platform/model-call-content";
import { wellFormedJson } from "@/lib/readings/text/well-formed";

/** What the adapters that speak a vendor's HTTP API share: the request with its retries, and the neutral shapes. */

const DEFAULT_TIMEOUT_MS = 10 * 60_000;
const DEFAULT_MAX_RETRIES = 2;
const RETRY_BASE_MS = 500;
const RETRY_MAX_MS = 8_000;

export type Json = Record<string, unknown>;

export function isRecord(value: unknown): value is Json {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * The server answered with an error status. The message names only who answered and the status,
 * since it is stored and shown (ADR-0018 §13); the server's own text is on `body`, for the code
 * that reads why a request was turned down.
 */
export class ModelHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body?: string,
  ) {
    super(message);
    this.name = "ModelHttpError";
  }
}

export interface HttpOptions {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

/** Headers that sign a request: a key, a cloud login's token, or a signature over the body. */
export type Authorize = (request: {
  url: string;
  headers: Record<string, string>;
  body: string;
}) => Promise<Record<string, string>> | Record<string, string>;

export function bearer(apiKey: string | undefined): Authorize {
  const headers: Record<string, string> = apiKey ? { authorization: `Bearer ${apiKey}` } : {};
  return () => headers;
}

/**
 * A call that would fail the same way if asked again: a refused redirect, or a sign-in that
 * failed. The message is built from the vendor's label alone; what went wrong is on `cause`.
 */
export class ModelCallFinal extends Error {
  constructor(message: string, cause: unknown) {
    super(message, { cause });
    this.name = "ModelCallFinal";
  }
}

/** `fetch` refusing a redirect: a `TypeError` whose cause says so. */
function isRedirect(error: unknown): boolean {
  const cause = error instanceof TypeError ? error.cause : undefined;
  return cause instanceof Error && /redirect/i.test(cause.message);
}

function retryable(error: unknown): boolean {
  if (error instanceof ModelCallFinal) return false;
  if (error instanceof ModelHttpError)
    return error.status === 408 || error.status === 429 || error.status >= 500;
  // Anything else `fetch` threw: the network, or the time limit.
  return true;
}

/**
 * POSTs a JSON body, with the caller's time limit and retries; hands back the answer's text.
 * `failed` reads an answer the server sent as a success and says whether it is an error after
 * all (a gateway puts its upstream's failure in a 200 body); such an error is retried by its status.
 */
export function poster(
  url: string,
  label: string,
  authorize: Authorize,
  options: HttpOptions,
  failed?: (text: string, body: Json) => ModelHttpError | null,
) {
  const doFetch = options.fetch ?? fetch;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));

  async function once(body: Json, payload: string, timeoutMs: number): Promise<string> {
    const base = { "content-type": "application/json" };
    let signed: Record<string, string>;
    try {
      signed = await authorize({ url, headers: base, body: payload });
    } catch (error) {
      throw new ModelCallFinal(`${label}: the sign-in failed`, error);
    }
    const headers = { ...base, ...signed };
    let response: Response;
    try {
      response = await doFetch(url, {
        method: "POST",
        headers,
        body: payload,
        // A redirect would carry the prompt, and on some hosts the key, to another address.
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      if (isRedirect(error))
        throw new ModelCallFinal(`${label} answered with a redirect, which is not followed`, error);
      throw error;
    }
    const text = await response.text();
    if (!response.ok)
      throw new ModelHttpError(
        response.status,
        `${label} answered ${response.status}`,
        text.slice(0, 500),
      );
    const error = failed?.(text, body);
    if (error) throw error;
    return text;
  }

  return async function post(
    body: Json,
    limits: { timeoutMs?: number; maxRetries?: number },
  ): Promise<string> {
    const payload = JSON.stringify(wellFormedJson(body));
    const retries = Math.max(0, limits.maxRetries ?? DEFAULT_MAX_RETRIES);
    for (let attempt = 0; ; attempt++) {
      try {
        return await once(body, payload, limits.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      } catch (error) {
        if (attempt >= retries || !retryable(error)) throw error;
        await sleep(Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** attempt));
      }
    }
  };
}

/** A model that thinks spends its cap on thinking first, so a small cap gets this much. */
export const REASONING_MIN_TOKENS = 4_096;

/** What a reasoning model may generate for a call that asked for `maxTokens`, within the deployment's cap. */
export function reasoningCap(maxTokens: number, config: Pick<Config, "modelVendor">): number {
  return Math.min(
    Math.max(maxTokens, REASONING_MIN_TOKENS),
    config.modelVendor.maxOutputTokens ?? Number.POSITIVE_INFINITY,
  );
}

/** The JSON events of a server-sent stream. */
export function streamEvents(text: string): Json[] {
  const events: Json[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      const event: unknown = JSON.parse(payload);
      if (isRecord(event)) events.push(event);
    } catch {
      // A partial event carries nothing.
    }
  }
  return events;
}

/** About four characters a token, for a server that reports no usage. */
export function estimateTokens(...parts: unknown[]): number {
  let chars = 0;
  for (const part of parts) {
    if (part === undefined || part === null) continue;
    chars += typeof part === "string" ? part.length : JSON.stringify(part).length;
  }
  return Math.ceil(chars / 4);
}

export function usageWith(input: number, output: unknown, cached: unknown): ModelUsage {
  return {
    inputTokens: input,
    outputTokens: typeof output === "number" ? output : 0,
    ...(typeof cached === "number" && cached >= 0 ? { cachedTokens: cached } : {}),
  };
}

/** A tool's arguments: a JSON object, else none. */
export function readArgs(value: unknown): Record<string, unknown> {
  try {
    const parsed: unknown = typeof value === "string" ? JSON.parse(value) : value;
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** Tool names as the APIs take them (`^[a-zA-Z0-9_-]{1,64}$`), and the way back. */
export function toolNames(tools: readonly ChatTool[]) {
  const clean = (name: string) => name.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64) || "tool";
  const safeOf = new Map<string, string>();
  const nameOf = new Map<string, string>();
  for (const tool of tools) {
    const base = clean(tool.name);
    let safe = base;
    for (let n = 2; nameOf.has(safe); n++) safe = `${base.slice(0, 60)}_${n}`;
    safeOf.set(tool.name, safe);
    nameOf.set(safe, tool.name);
  }
  return {
    safe: (name: string) => safeOf.get(name) ?? clean(name),
    original: (safe: string) => nameOf.get(safe) ?? safe,
  };
}

export type ToolNames = ReturnType<typeof toolNames>;

export function toolParameters(tool: ChatTool): Json {
  return { properties: {}, ...tool.parameters, type: "object" };
}

/** A result whose call is not in the conversation can't be sent as one; it becomes plain text, as on Claude. */
export function orphanResult(message: Extract<ChatMessage, { role: "tool" }>): string {
  return `Tool result: ${message.content}`;
}

export function resultText(message: Extract<ChatMessage, { role: "tool" }>): string {
  return message.isError ? `Error: ${message.content}` : message.content;
}

/* - What a call's span may show --------------------------------------------- */

export function textContent(request: TextRequest): ModelCallContent<TextReply> {
  return {
    ...(request.system ? { system: [{ type: "text", content: request.system }] } : {}),
    input: [{ role: "user", parts: [{ type: "text", content: request.user }] }],
    output: (reply) => [{ role: "assistant", parts: [{ type: "text", content: reply.text }] }],
  };
}

function turnParts(turn: { text: string; calls: ChatReply["calls"] }): ContentPart[] {
  return [
    ...(turn.text ? [{ type: "text" as const, content: turn.text }] : []),
    ...turn.calls.map((call) => ({
      type: "tool_call" as const,
      id: call.id,
      name: call.name,
      arguments: call.args,
    })),
  ];
}

export function chatContent(request: ChatRequest): ModelCallContent<ChatReply> {
  return {
    ...(request.system ? { system: [{ type: "text", content: request.system }] } : {}),
    input: request.messages.map((message) => {
      if (message.role === "user")
        return { role: "user", parts: [{ type: "text", content: message.text }] };
      if (message.role === "tool")
        return {
          role: "tool",
          parts: [{ type: "tool_call_response", id: message.callId, response: message.content }],
        };
      return { role: "assistant", parts: turnParts(message) };
    }),
    output: (reply) => [{ role: "assistant", parts: turnParts(reply) }],
  };
}

/** The shape of an answer to a schema, with a placeholder for each value: what to write, not the schema. */
export function schemaShape(schema: unknown, depth = 0): unknown {
  if (!isRecord(schema) || depth > 6) return "<value>";
  if (Array.isArray(schema.enum)) return `<one of: ${schema.enum.map(String).join(", ")}>`;
  const type = Array.isArray(schema.type) ? schema.type.find((t) => t !== "null") : schema.type;
  if (type === "object" || isRecord(schema.properties)) {
    const properties = isRecord(schema.properties) ? schema.properties : {};
    return Object.fromEntries(
      Object.entries(properties).map(([key, value]) => [key, schemaShape(value, depth + 1)]),
    );
  }
  if (type === "array") return [schemaShape(schema.items, depth + 1)];
  if (type === "boolean") return "<true or false>";
  if (type === "integer" || type === "number") return "<number>";
  return "<text>";
}

/** A schema put into words, for a server that takes no schema. */
export function schemaInstruction(schema: Json): string {
  return [
    "Answer with one JSON object and nothing else: no words before or after it, no code fence.",
    `Write it in this shape, with your real values in place of each <...>: ${JSON.stringify(schemaShape(schema))}`,
    `It must fit this JSON schema (the rules for the answer, not the answer): ${JSON.stringify(schema)}`,
  ].join("\n");
}
