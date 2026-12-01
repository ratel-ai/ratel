import type { Config } from "@/config";
import type { ModelTier } from "@/lib/contracts/models";

type VendorKeys = Pick<Config, "openai" | "vendors">;

/**
 * Every vendor a deployment can name in `modelVendor.name` (MODEL_PROVIDER, ADR-0009 §3). A customer knows which
 * vendor they have an account with, not which wire format it speaks, so the vendor is the
 * setting and the format is this table's business.
 *
 * `models` are the vendor's nearest equivalents of the Claude models each tier runs on today
 * (deep Opus 5.5, standard Sonnet 5.5, fast Haiku 5.5). A vendor that serves Claude itself
 * (`servesClaude`) keeps the very same models, and so does a gateway, under its own names for
 * them (`anthropic/claude-sonnet-5.5`). Tiers are Ratel's own: a
 * deployment names one model for everything (`MODEL`) or a feature's (`MODEL_FEATURE_<FEATURE>`).
 */

export type VendorName =
  | "claude"
  | "openai"
  | "gcp"
  | "bedrock"
  | "openrouter"
  | "vercel"
  | "ollama"
  | "llama.cpp"
  | "litellm"
  | "custom"
  | "fake";

export interface Vendor {
  name: VendorName;
  /** As a person reads it. */
  label: string;
  /** Reached with an account and nothing else; the others are a server the customer runs or names. */
  hosted: boolean;
  /** Serves the Claude models, under their own names. */
  servesClaude?: boolean;
  /** The vendor's address. */
  baseUrl?: string;
  /** Its own key, out of the settings. */
  key?: (config: VendorKeys) => string | undefined;
  /** The variable that key is set in, for the messages that name it. */
  keyVariable?: string;
  /** One key to many vendors' models, which it names `vendor/model`. */
  gateway?: boolean;
  /** A server's plain address gets this path. */
  path?: string;
  models?: Readonly<Record<ModelTier, string>>;
  /** Which recorded models a replay can run as they were. */
  replays?: RegExp;
  /** The vendor on a spend line, by OpenTelemetry's provider names where it has one. */
  provider: string;
}

const SERVER = { hosted: false, path: "/v1" } as const;

/** A gateway serves Claude itself, so its tiers are the Claude models every feature was tuned on. */
const GATEWAY_MODELS = {
  deep: "anthropic/claude-opus-5.5",
  standard: "anthropic/claude-sonnet-5.5",
  fast: "anthropic/claude-haiku-5.5",
} as const;

/** A model as a gateway names it: `vendor/model`. A run recorded on one is replayed on it. */
const GATEWAY_ID = /^[a-z0-9-]+\/[\w.:-]+$/i;

export const VENDORS: Readonly<Record<VendorName, Vendor>> = {
  claude: {
    name: "claude",
    label: "Claude",
    hosted: true,
    servesClaude: true,
    replays: /^claude-[a-z0-9.-]+$/i,
    provider: "anthropic",
  },
  // https://developers.openai.com/api/docs/models (checked 2026-11-23). Opus 5.5 sits between
  // Sol and Astra; the deep tier takes Astra so that it is never the weaker model. Sol and Luna
  // are priced as Sonnet 5.5 and Haiku 5.5 are.
  openai: {
    name: "openai",
    label: "OpenAI",
    hosted: true,
    baseUrl: "https://api.openai.com/v1",
    key: (config) => config.openai.apiKey,
    keyVariable: "OPENAI_API_KEY",
    models: { deep: "gpt-6.2-astra", standard: "gpt-6.2-sol", fast: "gpt-6-luna" },
    replays: /^(gpt-|chatgpt-|o\d)/i,
    provider: "openai",
  },
  gcp: {
    name: "gcp",
    label: "Google Cloud (Vertex AI)",
    hosted: true,
    servesClaude: true,
    replays: /^(claude|gemini)-[a-z0-9.-]+$/i,
    provider: "gcp.vertex_ai",
  },
  bedrock: {
    name: "bedrock",
    label: "Amazon Bedrock",
    hosted: true,
    servesClaude: true,
    replays: /^claude-[a-z0-9.-]+$/i,
    provider: "aws.bedrock",
  },
  // https://openrouter.ai/api/v1/models and https://ai-gateway.vercel.sh/v1/models (checked
  // 2026-12-01): both name the three Claude models this way, with tools, schemas and reasoning.
  openrouter: {
    name: "openrouter",
    label: "OpenRouter",
    hosted: true,
    gateway: true,
    baseUrl: "https://openrouter.ai/api/v1",
    key: (config) => config.vendors.openrouterApiKey,
    keyVariable: "OPENROUTER_API_KEY",
    models: GATEWAY_MODELS,
    replays: GATEWAY_ID,
    provider: "openrouter",
  },
  vercel: {
    name: "vercel",
    label: "Vercel AI Gateway",
    hosted: true,
    gateway: true,
    baseUrl: "https://ai-gateway.vercel.sh/v1",
    key: (config) => config.vendors.aiGatewayApiKey,
    keyVariable: "AI_GATEWAY_API_KEY",
    models: GATEWAY_MODELS,
    replays: GATEWAY_ID,
    provider: "vercel",
  },
  ollama: { ...SERVER, name: "ollama", label: "Ollama", provider: "ollama" },
  "llama.cpp": { ...SERVER, name: "llama.cpp", label: "llama.cpp", provider: "llama.cpp" },
  litellm: { ...SERVER, name: "litellm", label: "LiteLLM", provider: "litellm" },
  custom: { name: "custom", label: "Another server", hosted: false, provider: "custom" },
  fake: { name: "fake", label: "Fake (tests)", hosted: false, provider: "fake" },
};

/** Other spellings of a vendor's name. */
const ALIASES: Readonly<Record<string, VendorName>> = {
  anthropic: "claude",
  llamacpp: "llama.cpp",
  "llama-cpp": "llama.cpp",
  "vercel-ai-gateway": "vercel",
  "ai-gateway": "vercel",
};

/** The vendor a name means, or undefined: a name that is not in the table selects nothing. */
export function vendorNamed(name: string): Vendor | undefined {
  const lower = name.toLowerCase();
  if (Object.hasOwn(VENDORS, lower)) return VENDORS[lower as VendorName];
  return Object.hasOwn(ALIASES, lower) ? VENDORS[ALIASES[lower]] : undefined;
}

/** A Claude model, which a vendor that serves Claude answers in Claude's own format. */
export function isClaudeModel(model: string): boolean {
  return /^claude-/i.test(model) || /(^|\.)anthropic\./i.test(model);
}
