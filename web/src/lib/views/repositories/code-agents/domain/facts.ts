/**
 * What the model says about one agent, checked: its name, its model, its prompts, and its tools.
 * An MCP server the agent connects to is a tool of kind `mcp` (its `schema` holds the transport
 * and the URL or command); a tool the provider runs (web search, code execution) is `client`.
 */

export type ToolKind = "tool" | "mcp" | "client";

export const TOOL_KINDS: readonly ToolKind[] = ["tool", "mcp", "client"];

export type CodeAgentTool = {
  name: string;
  description: string | null;
  schema: unknown;
  kind: ToolKind;
};

export type CodeAgentPrompt = { name: string; text: string };

export type AgentFacts = {
  name: string | null;
  model: string | null;
  prompts: CodeAgentPrompt[];
  tools: CodeAgentTool[];
};

/** The model's facts as it gave them, and the fingerprint of the input they answer. */
export type ModelFacts = { fingerprint: string; facts: AgentFacts };

/** Part of each fingerprint: raise it when {@link parseFacts} keeps something else of an answer. */
export const FACTS_VERSION = 1;

/** The caps of what is kept from an answer. */
const LIMITS = { name: 200, prompts: 20, promptText: 20_000, tools: 100, description: 2_000 };

/** The JSON schema of the answer, for the model's structured output. */
export const FACTS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["name", "model", "prompts", "tools"],
  properties: {
    name: {
      anyOf: [{ type: "string" }, { type: "null" }],
      description: "The agent's name in the code, or null.",
    },
    model: {
      anyOf: [{ type: "string" }, { type: "null" }],
      description: "The model id the agent calls, as written in the code, or null.",
    },
    prompts: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "text"],
        properties: { name: { type: "string" }, text: { type: "string" } },
      },
    },
    tools: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "description", "schema", "kind"],
        properties: {
          name: { type: "string" },
          description: { anyOf: [{ type: "string" }, { type: "null" }] },
          schema: {
            anyOf: [{ type: "string" }, { type: "null" }],
            description:
              "The tool's input schema as JSON text; for an MCP server its transport and URL or command as JSON text.",
          },
          kind: { type: "string", enum: [...TOOL_KINDS] },
        },
      },
    },
  },
} as const;

/** The facts in a model's answer; what does not fit the schema is dropped, never guessed. */
export function parseFacts(value: unknown): AgentFacts {
  const record = isRecord(value) ? value : {};
  return {
    name: text(record.name, LIMITS.name),
    model: text(record.model, LIMITS.name),
    prompts: list(record.prompts)
      .flatMap((item) => {
        const name = text(item.name, LIMITS.name);
        const body = text(item.text, LIMITS.promptText);
        return name && body ? [{ name, text: body }] : [];
      })
      .slice(0, LIMITS.prompts),
    tools: list(record.tools)
      .flatMap((item) => {
        const name = text(item.name, LIMITS.name);
        if (!name) return [];
        const kind = TOOL_KINDS.includes(item.kind as ToolKind) ? (item.kind as ToolKind) : "tool";
        return [
          {
            name,
            description: text(item.description, LIMITS.description),
            schema: schemaOf(item.schema),
            kind,
          },
        ];
      })
      .slice(0, LIMITS.tools),
  };
}

function schemaOf(value: unknown): unknown {
  if (typeof value !== "string") return isRecord(value) ? value : null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function text(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

function list(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
