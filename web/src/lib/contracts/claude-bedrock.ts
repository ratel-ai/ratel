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
