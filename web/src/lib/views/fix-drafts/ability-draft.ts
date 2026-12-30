import type { CraftedToolDef } from "@/lib/views/eval-gate/types";
import type { DraftModel } from "@/lib/views/fix-drafts/model";

/**
 * The drafted definition of a tool that does not exist yet: what a "Build a
 * tool to …" fix offers the model when the eval gate replays past runs. A draft
 * only: the customer writes the real tool. Pure.
 */

/** Parameters a drafted tool has at most. */
const MAX_PARAMETERS = 8;
const NAME = /^[a-z][a-z0-9_]{2,63}$/;
const TYPES = ["string", "number", "integer", "boolean"] as const;

export const ABILITY_DRAFT_SCHEMA = {
  type: "object",
  properties: {
    existing: {
      type: "string",
      description:
        "the name of the listed tool that already does this request, even under other words; empty when none does",
    },
    name: { type: "string", description: "snake_case, a verb first, like the agent's own tools" },
    description: {
      type: "string",
      description: "one or two sentences: what it does and when to use it",
    },
    parameters: {
      type: "array",
      description: "what the tool needs to do it, the fewest that are enough",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          type: { type: "string", enum: [...TYPES] },
          description: { type: "string" },
          required: { type: "boolean" },
        },
        required: ["name", "type", "description", "required"],
        additionalProperties: false,
      },
    },
  },
  required: ["existing", "name", "description", "parameters"],
  additionalProperties: false,
} as const;

export interface AbilityDraftTool {
  name: string;
  description: string;
}

/** The prompt for one ability: what people ask for, and the agent's own tools for the style. */
export function abilityDraftPrompt(
  ability: string,
  tools: readonly AbilityDraftTool[],
): { system: string; user: string } {
  return {
    system:
      "You design one tool for an AI agent. People ask the agent for something it has no tool for. " +
      "Write the definition of the tool that would let it do the request: a name, a description and its parameters. " +
      "Match the naming and the style of the agent's own tools. First check the list: when one of its tools already does the request, " +
      "say its name in `existing` instead of designing the same tool again. Answer with JSON only.",
    user: [
      `What people ask for: ${ability}`,
      "",
      "The agent's tools today:",
      ...(tools.length > 0
        ? tools.map((tool) => `- ${tool.name}: ${tool.description}`)
        : ["(none known)"]),
    ].join("\n"),
  };
}

/** The listed tool the model says already does the request; null when it names none, or one not listed. */
export function existingToolOf(text: string, listed: ReadonlySet<string>): string | null {
  try {
    const value = JSON.parse(text) as { existing?: unknown } | null;
    const name = typeof value?.existing === "string" ? value.existing.trim() : "";
    return listed.has(name) ? name : null;
  } catch {
    return null;
  }
}

/** The model's answer as a tool the replay can offer; null when it is not usable (a taken or odd name, no description). */
export function parseAbilityDraft(text: string, taken: ReadonlySet<string>): CraftedToolDef | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const name = typeof record.name === "string" ? record.name.trim() : "";
  const description = typeof record.description === "string" ? record.description.trim() : "";
  if (!NAME.test(name) || taken.has(name) || !description) return null;
  const properties: Record<string, { type: string; description: string }> = {};
  const required: string[] = [];
  for (const raw of Array.isArray(record.parameters) ? record.parameters : []) {
    if (Object.keys(properties).length >= MAX_PARAMETERS) break;
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const key = typeof item.name === "string" ? item.name.trim() : "";
    if (!NAME.test(key) || key in properties) continue;
    properties[key] = {
      type: TYPES.find((type) => type === item.type) ?? "string",
      description: typeof item.description === "string" ? item.description.trim() : "",
    };
    if (item.required === true) required.push(key);
  }
  return {
    name,
    description: description.slice(0, 600),
    parameters: { type: "object", properties, required },
    replaces: [],
    added: true,
  };
}

/** `EVAL_GATE_MOCK_MODEL=1`: a fixed draft named after the ability, with no network. */
export function standInAbilityModel(ability: string, model: string): DraftModel {
  return {
    model,
    async complete() {
      return {
        text: JSON.stringify({
          name:
            ability
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, "_")
              .replace(/^_+|_+$/g, "")
              .slice(0, 64) || "new_tool",
          description: `Use it to ${ability}. Local stand-in draft.`,
          parameters: [
            { name: "details", type: "string", description: "What to do.", required: true },
          ],
        }),
        usage: { inputTokens: 0, outputTokens: 0 },
      };
    },
  };
}
