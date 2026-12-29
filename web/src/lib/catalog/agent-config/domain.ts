import { z } from "zod";
import { KEBAB_RE } from "@/lib/catalog/manage";

/**
 * Prompts and models, the agent config a project keeps in its Catalog (ADR-0019): the lifecycle,
 * the Zod inputs the console routes and the MCP operations share, and the `{{name}}` variables of
 * a prompt. Pure, so it tests without a database. The SDK fills the variables by the same rule
 * (`__fixtures__/agent-config-vectors.json` pins it).
 */

export const AGENT_CONFIG_KINDS = ["prompt", "model"] as const;
export type AgentConfigKind = (typeof AGENT_CONFIG_KINDS)[number];

export const AGENT_CONFIG_STATUSES = ["draft", "published", "archived"] as const;
export type AgentConfigStatus = (typeof AGENT_CONFIG_STATUSES)[number];

/* — Variables —————————————————————————————————————————————————————————————— */

/** `{{name}}` with optional spaces inside the braces; a name is a letter or `_`, then word characters. */
export const VARIABLE = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;

/** Each variable a prompt's text uses, once, in the order it first appears. */
export function promptVariables(text: string): string[] {
  const seen = new Set<string>();
  for (const match of text.matchAll(VARIABLE)) seen.add(match[1]);
  return [...seen];
}

/**
 * The text with each variable that has a value replaced by it, as it is. A variable without a
 * value stays as written and is listed in `missing`, so a preview shows what the agent would miss.
 */
export function renderPrompt(
  text: string,
  values: Readonly<Record<string, string>>,
): { text: string; missing: string[] } {
  const missing = new Set<string>();
  const rendered = text.replace(VARIABLE, (whole, name: string) => {
    if (Object.hasOwn(values, name)) return values[name];
    missing.add(name);
    return whole;
  });
  return { text: rendered, missing: [...missing] };
}

/* — Validation ————————————————————————————————————————————————————————————— */

export const MAX_NAME = 128;
export const MAX_DESCRIPTION = 4 * 1024;
/** As a skill body: a system prompt is long, but not a document. */
export const MAX_PROMPT_TEXT = 256 * 1024;
const MAX_PROVIDER = 64;
const MAX_MODEL = 256;
const MAX_SETTINGS = 32;
const MAX_SETTING_TEXT = 256;

const name = z
  .string()
  .min(1)
  .max(MAX_NAME)
  .regex(KEBAB_RE, "name must be kebab-case (lowercase letters, digits, single hyphens)");
const description = z.string().max(MAX_DESCRIPTION);
const text = z.string().min(1, "the prompt needs some text").max(MAX_PROMPT_TEXT);
const provider = z
  .string()
  .min(1)
  .max(MAX_PROVIDER)
  .regex(/^[a-z0-9][a-z0-9._-]*$/, "provider is a lowercase id such as anthropic or openai");
const model = z.string().trim().min(1, "the model id is required").max(MAX_MODEL);

/** A setting the SDK hands to the model call as it is: a number, a short string or a boolean. */
const settingValue = z.union([z.number(), z.string().max(MAX_SETTING_TEXT), z.boolean()]);
const settingKey = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]*$/, "a setting name is a letter, then letters, digits or _");

/** The settings every vendor shares, with their ranges; any other one is passed through. */
const KNOWN_SETTINGS: Readonly<Record<string, z.ZodType>> = {
  temperature: z.number().min(0).max(2),
  topP: z.number().min(0).max(1),
  maxOutputTokens: z.number().int().min(1).max(10_000_000),
};

export const modelSettings = z.record(settingKey, settingValue).superRefine((settings, ctx) => {
  const keys = Object.keys(settings);
  if (keys.length > MAX_SETTINGS) {
    ctx.addIssue({ code: "custom", message: `at most ${MAX_SETTINGS} settings` });
  }
  for (const key of keys) {
    const known = KNOWN_SETTINGS[key];
    if (!known) continue;
    const result = known.safeParse(settings[key]);
    if (!result.success) {
      ctx.addIssue({
        code: "custom",
        path: [key],
        message: result.error.issues[0]?.message ?? `invalid ${key}`,
      });
    }
  }
});
export type ModelSettings = Record<string, string | number | boolean>;

/** The status a create may set: never archived. */
const createStatus = z.enum(["draft", "published"]).optional().default("draft");
const expectedVersion = z.number().int().min(1).optional();

export const createPromptInput = z.object({
  name,
  description: description.optional().default(""),
  text,
  status: createStatus,
});
export type CreatePromptInput = z.infer<typeof createPromptInput>;

export const editPromptInput = z
  .object({
    expectedVersion,
    name: name.optional(),
    description: description.optional(),
    text: text.optional(),
  })
  .refine(
    (v) => v.name !== undefined || v.description !== undefined || v.text !== undefined,
    "provide at least one field to change",
  );
export type EditPromptInput = z.infer<typeof editPromptInput>;

export const createModelInput = z.object({
  name,
  description: description.optional().default(""),
  provider,
  model,
  settings: modelSettings.optional().default({}),
  status: createStatus,
});
export type CreateModelInput = z.infer<typeof createModelInput>;

export const editModelInput = z
  .object({
    expectedVersion,
    name: name.optional(),
    description: description.optional(),
    provider: provider.optional(),
    model: model.optional(),
    settings: modelSettings.optional(),
  })
  .refine(
    (v) =>
      v.name !== undefined ||
      v.description !== undefined ||
      v.provider !== undefined ||
      v.model !== undefined ||
      v.settings !== undefined,
    "provide at least one field to change",
  );
export type EditModelInput = z.infer<typeof editModelInput>;

/** A publish or archive: an optional version guard. */
export const transitionInput = z.object({ expectedVersion });
export type TransitionInput = z.infer<typeof transitionInput>;
