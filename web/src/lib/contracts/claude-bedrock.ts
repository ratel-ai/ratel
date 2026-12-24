/** The Region that signs the call. From here the `eu.` profiles stay in EU member states (London and Zurich excluded). */
export const CLAUDE_BEDROCK_REGION = "eu-central-1";

/**
 * The EU inference profile of each model that has one, from AWS's model cards.
 * Claude Fable has none: it is global only.
 */
export const CLAUDE_EU_PROFILES: Readonly<Record<string, string>> = {
  "claude-opus-5-5": "eu.anthropic.claude-opus-5-5",
  "claude-opus-5": "eu.anthropic.claude-opus-5",
  "claude-opus-4-8": "eu.anthropic.claude-opus-4-8",
  "claude-opus-4-7": "eu.anthropic.claude-opus-4-7",
  "claude-opus-4-6": "eu.anthropic.claude-opus-4-6-v1",
  "claude-opus-4-5": "eu.anthropic.claude-opus-4-5-20251101-v1:0",
  "claude-sonnet-5-5": "eu.anthropic.claude-sonnet-5-5",
  "claude-sonnet-5": "eu.anthropic.claude-sonnet-5",
  "claude-sonnet-4-6": "eu.anthropic.claude-sonnet-4-6",
  "claude-sonnet-4-5": "eu.anthropic.claude-sonnet-4-5-20250929-v1:0",
  "claude-haiku-5-5": "eu.anthropic.claude-haiku-5-5",
  "claude-haiku-4-5": "eu.anthropic.claude-haiku-4-5-20251001-v1:0",
};

/**
 * The EU inference profile of a model id. A dated snapshot suffix (`-YYYYMMDD`) is removed
 * first. Null when the model has no EU profile. Only the table's own keys count, so
 * `toString` and other prototype names give null.
 */
export function claudeEuProfile(model: string): string | null {
  const base = model.replace(/-\d{8}$/, "");
  return Object.hasOwn(CLAUDE_EU_PROFILES, base) ? CLAUDE_EU_PROFILES[base] : null;
}

/** The Region that signs a US call. From here the `us.` profiles stay in US Regions (us-east-1, us-east-2, us-west-2). */
export const CLAUDE_BEDROCK_US_REGION = "us-east-1";

/**
 * The US inference profile of each model: the EU profile's model id in the US geography (AWS
 * names a model the same in every geography, only the `eu.` / `us.` prefix differs).
 */
export const CLAUDE_US_PROFILES: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(CLAUDE_EU_PROFILES).map(([model, profile]) => [
    model,
    profile.replace(/^eu\./, "us."),
  ]),
);

/** The US inference profile of a model id, as `claudeEuProfile`. Null when it has none. */
export function claudeUsProfile(model: string): string | null {
  const base = model.replace(/-\d{8}$/, "");
  return Object.hasOwn(CLAUDE_US_PROFILES, base) ? CLAUDE_US_PROFILES[base] : null;
}

/** A Bedrock geography Claude can run in: the EU or the US, never global. */
export type BedrockArea = "eu" | "us";

/** The geography of a Claude backend: `bedrock` is the EU (its meaning before `bedrock-us`), null for the API. */
export function bedrockAreaOf(backend: string): BedrockArea | null {
  if (backend === "bedrock") return "eu";
  if (backend === "bedrock-us") return "us";
  return null;
}

/** The Region that signs a call in a geography. */
export function bedrockRegionOf(area: BedrockArea): string {
  return area === "us" ? CLAUDE_BEDROCK_US_REGION : CLAUDE_BEDROCK_REGION;
}

/** The inference profile of a model id in a geography; null when the model has none there. */
export function claudeBedrockProfile(model: string, area: BedrockArea): string | null {
  return area === "us" ? claudeUsProfile(model) : claudeEuProfile(model);
}

/** The Bedrock backend a setting names, or null when it names none. */
export function bedrockBackendNamed(named: string | undefined): "bedrock" | "bedrock-us" | null {
  return named === "bedrock" || named === "bedrock-us" ? named : null;
}
