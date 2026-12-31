import { createHash } from "node:crypto";
import type Anthropic from "@anthropic-ai/sdk";
import { type Config, getConfig } from "@/config";
import { anthropicUsage, trackModelCall } from "@/lib/platform/model-call";
import { type ProviderChoice, providersForProject } from "@/lib/platform/provider-routing";
import { anthropicClient, servingBackend } from "@/lib/readings/anthropic/client";
import { wellFormedJson } from "@/lib/readings/text/well-formed";
import { FACTS_SCHEMA, FACTS_VERSION, parseFacts } from "../domain/facts";
import type { FactsInput, FactsModel } from "../ports";

export const DETECT_MODEL = "claude-sonnet-5-5";
export const DETECT_FEATURE = "repositories_detect";
const MAX_TOKENS = 8_000;

const SYSTEM = `You read the source files of one AI agent in a customer's repository and report its facts as JSON.
- name: the agent's name as the code gives it, or null.
- model: the model id the agent calls, exactly as written (for example "gpt-5.1" or "claude-sonnet-5-5"), or null when the code does not say it.
- prompts: each system prompt or instruction text the agent sends, with a short name (the variable or file it comes from). Copy the text as written.
- tools: each tool the agent can call. kind "tool" for a function the code defines, with its description and its input schema as JSON text. kind "mcp" for each MCP server the agent connects to: the name is the server's name, and the schema is JSON text with its transport and its URL or command. kind "client" for a tool the model provider runs (web search, code execution).
Report only what the files show. Never invent a value. Never copy a secret, a key or a token.`;

/**
 * The facts model on Claude: one call per candidate, recorded as a model call that Ratel pays for
 * (`repositories_detect`). Null when the deployment has no Claude backend. Each call goes to the
 * Claude backend of the project's organization (ADR-0034).
 */
export function claudeFactsModel(
  config: Pick<Config, "anthropic"> = getConfig(),
  providersOf: (projectId: string) => Promise<ProviderChoice> = providersForProject,
): FactsModel | null {
  const deploymentClient = anthropicClient({ maxRetries: 1 }, config);
  if (!deploymentClient) return null;
  // One client per backend for the model's life: a client looks its cloud login up again each
  // time it is built. `undefined` is the deployment's own backend, as before the port.
  const clients = new Map<ProviderChoice["claude"], ReturnType<typeof anthropicClient>>([
    [undefined, deploymentClient],
  ]);
  const clientFor = (claude: ProviderChoice["claude"]) => {
    if (!clients.has(claude))
      clients.set(claude, anthropicClient({ maxRetries: 1 }, config, claude));
    return clients.get(claude) ?? null;
  };
  return {
    model: DETECT_MODEL,
    fingerprint: (input) => requestFingerprint(detectionRequest(input)),
    async extract({ projectId, ...input }) {
      const { claude } = await providersOf(projectId);
      const client = clientFor(claude);
      if (!client) throw new Error("The organization of this project has no Claude backend.");
      const request = detectionRequest(input);
      const message = await trackModelCall(
        {
          provider: "anthropic",
          model: DETECT_MODEL,
          feature: DETECT_FEATURE,
          payer: "ratel",
          projectId,
          backend: servingBackend(config, claude) ?? undefined,
          // Never `content` here: a call Ratel pays for is a span in Ratel's own project, and this
          // prompt and its answer hold a customer's source code.
        },
        () => client.messages.create(wellFormedJson(request)),
        anthropicUsage,
      );
      if (message.stop_reason === "refusal" || message.stop_reason === "max_tokens") {
        throw new Error(`The detection call stopped: ${message.stop_reason}.`);
      }
      const text = message.content
        .filter((block): block is Anthropic.TextBlock => block.type === "text")
        .map((block) => block.text)
        .join("");
      return parseFacts(answerOf(text));
    },
  };
}

/** The whole request of one candidate: all that decides the answer is in it. */
export function detectionRequest({
  candidate,
  files,
}: FactsInput): Anthropic.MessageCreateParamsNonStreaming {
  const user = [
    `Agent folder: ${candidate.folder || "(repository root)"}`,
    `Language: ${candidate.language}. Framework: ${candidate.framework}. Entry point: ${candidate.entryPoint}.`,
    ...files.map((file) => `<file path="${file.path}">\n${file.content}\n</file>`),
  ].join("\n\n");
  return {
    model: DETECT_MODEL,
    max_tokens: MAX_TOKENS,
    system: SYSTEM,
    messages: [{ role: "user", content: user }],
    output_config: { format: { type: "json_schema", schema: FACTS_SCHEMA }, effort: "low" },
  };
}

/** The digest of a request as it is sent, and of the version of what is kept from its answer. */
export function requestFingerprint(request: Anthropic.MessageCreateParamsNonStreaming): string {
  return createHash("sha256")
    .update(JSON.stringify([FACTS_VERSION, wellFormedJson(request)]))
    .digest("hex");
}

/** The answer's JSON. The parser's own error quotes the answer, and the caller logs the error. */
function answerOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("The detection answer was not JSON.");
  }
}
