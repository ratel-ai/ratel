import { type Config, getConfig } from "@/config";
import { deploymentEnvironment } from "@/lib/platform/environment";
import { recordModelCall } from "@/lib/platform/model-call";
import type { AnthropicBackend } from "@/lib/readings/anthropic/client";
import { models, providerFor } from "@/lib/readings/models";
import { mockModelsEnabled } from "@/lib/views/eval-gate/models";
import type { PromptDraftModel } from "./ports";

/**
 * The model that drafts a prompt edit (RTL-2303), through the model kit as the feature
 * `prompt_edit_draft`: never a vendor call of its own. No configured model is no draft and no
 * card. With `EVAL_GATE_MOCK_MODEL=1` outside production, a stand-in with no network adds one
 * sentence after the prompt's last line.
 */

export const PROMPT_EDIT_FEATURE = "prompt_edit_draft";
export const DEFAULT_PROMPT_EDIT_MODEL = "claude-sonnet-5-5";
export const PROMPT_EDIT_MAX_TOKENS = 2048;
/** The most one draft may cost, as a fix draft (`fix-drafts/model.ts`). */
export const PROMPT_EDIT_BUDGET_USD = 0.05;

/** The sentence the stand-in adds. */
export const STAND_IN_SENTENCE = "Before you answer, check the error the last tool call returned.";

export const PROMPT_EDIT_SCHEMA = {
  type: "object",
  properties: {
    rationale: {
      type: "string",
      description: "One or two plain sentences: what the runs got wrong and how the change helps.",
    },
    edits: {
      type: "array",
      description: "One to three minimal changes. Each names text that occurs once in the prompt.",
      items: {
        type: "object",
        properties: {
          find: { type: "string", description: "Exact text of the prompt to replace, once." },
          replace: { type: "string", description: "The new text in its place." },
        },
        required: ["find", "replace"],
        additionalProperties: false,
      },
    },
  },
  required: ["rationale", "edits"],
  additionalProperties: false,
} as const;

/** `claude`: the Claude backend of the project's organization (ADR-0031); undefined, the deployment's. */
export function promptDraftModelFromEnv(
  config: Config = getConfig(),
  environment: string = deploymentEnvironment(),
  claude?: AnthropicBackend | null,
): PromptDraftModel | null {
  if (mockModelsEnabled(config, environment)) return standInModel();
  const text = models.text(PROMPT_EDIT_FEATURE, { config, environment, claude });
  if (!text) return null;
  return {
    model: text.model,
    async complete({ system, user, maxTokens }) {
      const reply = await text.complete({
        system,
        user,
        schema: PROMPT_EDIT_SCHEMA,
        effort: "low",
        maxTokens,
        maxRetries: 0,
      });
      if (reply.stop === "refused") throw new Error("The model refused the draft request.");
      if (reply.stop === "cut_off") throw new Error("The draft exceeded the output token limit.");
      return {
        text: reply.text,
        usage: { inputTokens: reply.usage.inputTokens, outputTokens: reply.usage.outputTokens },
      };
    },
  };
}

/** A draft never made because no model is configured, as one `model_call` line. */
export function recordNoPromptModel(config: Config = getConfig()): void {
  recordModelCall({
    provider: providerFor(PROMPT_EDIT_FEATURE, { config }),
    model: config.evalGate.draftModel || DEFAULT_PROMPT_EDIT_MODEL,
    feature: PROMPT_EDIT_FEATURE,
    payer: "ratel",
    outcome: "skipped_no_key",
    durationMs: 0,
    calls: 1,
  });
}

/** The local stand-in: one sentence after the prompt's last non-empty line. */
export function standInModel(): PromptDraftModel {
  return {
    model: DEFAULT_PROMPT_EDIT_MODEL,
    async complete({ user }) {
      const prompt = /<prompt>\n([\s\S]*?)\n<\/prompt>/.exec(user)?.[1] ?? "";
      const last = prompt
        .split("\n")
        .filter((line) => line.trim())
        .at(-1);
      const edits = last ? [{ find: last, replace: `${last}\n${STAND_IN_SENTENCE}` }] : [];
      return {
        text: JSON.stringify({ rationale: "Local stand-in draft: no model was called.", edits }),
        usage: { inputTokens: 0, outputTokens: 0 },
      };
    },
  };
}
