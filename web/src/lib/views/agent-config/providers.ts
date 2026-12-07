import type { ModelSettings } from "@/lib/catalog/agent-config/domain";

/**
 * The model form's words: the providers it offers, the provider a model id most likely belongs
 * to (so picking a model the traces use fills both fields), and a settings line for a table cell.
 * Pure, for the client and the server alike.
 */

export const PROVIDERS = [
  { value: "anthropic", label: "Anthropic" },
  { value: "openai", label: "OpenAI" },
  { value: "google", label: "Google" },
  { value: "bedrock", label: "Amazon Bedrock" },
  { value: "azure", label: "Azure OpenAI" },
  { value: "vertex", label: "Google Vertex AI" },
  { value: "mistral", label: "Mistral" },
  { value: "xai", label: "xAI" },
  { value: "deepseek", label: "DeepSeek" },
  { value: "groq", label: "Groq" },
  { value: "openrouter", label: "OpenRouter" },
  { value: "ollama", label: "Ollama" },
] as const;

export function providerLabel(provider: string): string {
  return PROVIDERS.find((option) => option.value === provider)?.label ?? provider;
}

/** The provider a model id names, or null when its family is not one we know. */
export function guessProvider(model: string): string | null {
  const id = model.trim().toLowerCase();
  // Bedrock ids carry a region and a vendor: `us.anthropic.claude-…`, `anthropic.claude-…-v1:0`.
  if (/^([a-z]{2}\.)?(anthropic|meta|amazon|cohere|mistral)\.[a-z]/.test(id)) return "bedrock";
  const bare = id.includes("/") ? id.slice(id.lastIndexOf("/") + 1) : id;
  if (bare.startsWith("claude")) return "anthropic";
  if (/^(gpt|o\d|chatgpt|text-embedding)/.test(bare)) return "openai";
  if (bare.startsWith("gemini")) return "google";
  if (/^(mistral|codestral|magistral|ministral|pixtral)/.test(bare)) return "mistral";
  if (bare.startsWith("grok")) return "xai";
  if (bare.startsWith("deepseek")) return "deepseek";
  return null;
}

const SHARED: readonly { key: string; label: string }[] = [
  { key: "temperature", label: "temperature" },
  { key: "topP", label: "top P" },
  { key: "maxOutputTokens", label: "max output" },
];

const NUMBER = new Intl.NumberFormat("en-US");

function shown(value: string | number | boolean): string {
  return typeof value === "number" && Number.isInteger(value)
    ? NUMBER.format(value)
    : String(value);
}

/** `temperature 0.2 · max output 2,048 · reasoningEffort high`; none reads as the provider's own. */
export function settingsSummary(settings: ModelSettings): string {
  const known = SHARED.filter(({ key }) => Object.hasOwn(settings, key)).map(
    ({ key, label }) => `${label} ${shown(settings[key])}`,
  );
  const others = Object.keys(settings)
    .filter((key) => !SHARED.some((shared) => shared.key === key))
    .sort()
    .map((key) => `${key} ${shown(settings[key])}`);
  const parts = [...known, ...others];
  return parts.length > 0 ? parts.join(" · ") : "Provider defaults";
}
