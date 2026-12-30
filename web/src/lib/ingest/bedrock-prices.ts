import type { ModelPrice } from "./pricing";

/**
 * Models on Amazon Bedrock: how a name says which model a call used and where it ran, and what
 * that place adds to the price of the vendor.
 *
 * The forms of a name: a model id (`anthropic.claude-sonnet-5-5`, an in-region call), an inference
 * profile id (`eu.anthropic.…`, `global.anthropic.…`), and the ARN of one of them. An id can end
 * with a version (`-v1`, `-v1:0`). The ARN of an application inference profile or of provisioned
 * throughput holds no model, so such a call has no price.
 * https://docs.aws.amazon.com/bedrock/latest/userguide/inference-profiles.html
 */

/** Where a call ran: any region, one region or geography, or AWS GovCloud (US). */
export type BedrockScope = "global" | "regional" | "govcloud";

export interface BedrockCall {
  /** The model as its vendor names it, in lower case. It can still end with a date. */
  model: string;
  scope: BedrockScope;
}

export interface BedrockRates {
  /** The price of an in-region or geographic call, as a multiple of the vendor's price; absent, 1. */
  regional?: number;
  /** The same for AWS GovCloud (US). */
  govcloud?: number;
  /** Bedrock has one price for each prompt length, though the vendor charges more for a long one. */
  onePriceForAnyLength?: true;
}

const CLAUDE: BedrockRates = { regional: 1.1, govcloud: 1.2 };
const CLAUDE_NOT_IN_GOVCLOUD: BedrockRates = { regional: 1.1 };
const OPENAI: BedrockRates = { regional: 1.1 };
const OPENAI_IN_GOVCLOUD: BedrockRates = { regional: 1.1, govcloud: 1.35 };
const GROK: BedrockRates = { regional: 1.1, govcloud: 1.32, onePriceForAnyLength: true };

/**
 * The Bedrock prices of the models of the built-in table, keyed as there. A model that is not here
 * costs the vendor's price in each scope. Checked 2026-12-28:
 * - Claude: https://platform.claude.com/docs/en/about-claude/pricing (the premium starts with the
 *   4.5 models) and the list prices of 2026-12-21,
 *   https://assets.claude.com/b53f28c41b080e9544977cc2e67c482f1a137781.pdf. Sonnet 4.5 in GovCloud:
 *   https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrockFoundationModels/current/us-gov-west-1/index.json
 * - OpenAI and xAI: the price table of each model card,
 *   https://docs.aws.amazon.com/bedrock/latest/userguide/model-cards.html. The 6.2, 6.3 and Cyber
 *   models: checked 2026-12-29. The card of gpt-6-cyber has no price, the price list of us-east-1 has:
 *   https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrockFoundationModels/current/us-east-1/index.json
 *
 * Mistral models are left out: Bedrock prices them per region, and a model id names no region.
 */
const BEDROCK_RATES: Readonly<Record<string, BedrockRates>> = {
  "claude-fable-5-2": CLAUDE,
  "claude-mythos-5-2": CLAUDE,
  "claude-fable-5-1": CLAUDE,
  "claude-mythos-5-1": CLAUDE_NOT_IN_GOVCLOUD,
  "claude-fable-5": CLAUDE_NOT_IN_GOVCLOUD,
  "claude-mythos-5": CLAUDE_NOT_IN_GOVCLOUD,
  "claude-opus-5-6": CLAUDE,
  "claude-opus-5-5": CLAUDE,
  "claude-opus-5": CLAUDE,
  "claude-opus-4-8": CLAUDE,
  "claude-opus-4-7": CLAUDE_NOT_IN_GOVCLOUD,
  "claude-opus-4-6": CLAUDE,
  "claude-opus-4-5": CLAUDE_NOT_IN_GOVCLOUD,
  "claude-opus-4-1": {},
  "claude-opus-4": {},
  "claude-sonnet-5-6": CLAUDE,
  "claude-sonnet-5-5": CLAUDE,
  "claude-sonnet-5": CLAUDE,
  "claude-sonnet-4-6": CLAUDE,
  "claude-sonnet-4-5": CLAUDE,
  "claude-sonnet-4": {},
  "claude-haiku-5-5": CLAUDE,
  "claude-haiku-4-5": CLAUDE_NOT_IN_GOVCLOUD,

  "gpt-6.3-astra": OPENAI,
  "gpt-6.2-astra": OPENAI,
  "gpt-6.2-sol": OPENAI,
  "gpt-6.2-cyber": OPENAI,
  "gpt-6-cyber": OPENAI,
  "gpt-6-astra": OPENAI,
  "gpt-6.1-sol": OPENAI,
  "gpt-6.1-terra": OPENAI,
  "gpt-6-sol": OPENAI,
  "gpt-6-luna": OPENAI,
  "gpt-5.6-sol": OPENAI,
  "gpt-5.6-terra": OPENAI_IN_GOVCLOUD,
  "gpt-5.6-luna": OPENAI_IN_GOVCLOUD,
  "gpt-5.6-cyber": OPENAI_IN_GOVCLOUD,
  "gpt-5.5": OPENAI,
  "gpt-5.4": OPENAI_IN_GOVCLOUD,

  "grok-4.7": GROK,
  "grok-4.6": GROK,
  "grok-4.3": { govcloud: 1.2, onePriceForAnyLength: true },
};

/** `<geography>.<vendor>.<model>-v<version>`, the geography and the version optional. */
const MODEL_NAME = /^(?:([a-z]{2,6}|us-gov)\.)?(?:anthropic|openai|xai)\.(.+?)(?:-v\d+(?::\w+)*)?$/;
/** A GovCloud ARN, or a gateway's route with a GovCloud region (`bedrock/us-gov-west-1/…`). */
const IN_GOVCLOUD = /(?:^|\/)(?:arn:aws-us-gov:|us-gov-[a-z]+-\d+\/)/;
/** Oracle's service names models in the same way. Without this gateway prefix they read as Bedrock's. */
const ORACLE_PREFIX = "oci/";

/** The model and the scope that a Bedrock name holds; null for any other name. */
export function bedrockCall(name: string): BedrockCall | null {
  const id = name.toLowerCase();
  if (id.startsWith(ORACLE_PREFIX)) return null;
  const match = MODEL_NAME.exec(id.slice(id.lastIndexOf("/") + 1));
  if (!match) return null;
  const [, geography, model] = match;
  if (geography === "global") return { model, scope: "global" };
  const govcloud = geography === "us-gov" || IN_GOVCLOUD.test(id);
  return { model, scope: govcloud ? "govcloud" : "regional" };
}

/** What a call in `scope` pays for the model `key` of the built-in table, from the vendor's price. */
export function bedrockPrice(key: string, price: ModelPrice, scope: BedrockScope): ModelPrice {
  const rates = bedrockRatesOf(key);
  if (!rates) return price;
  const { longContext, ...base } = price;
  const factor = scope === "global" ? 1 : (rates[scope] ?? 1);
  return {
    ...times(base, factor),
    ...(longContext && !rates.onePriceForAnyLength
      ? { longContext: { ...times(longContext, factor), threshold: longContext.threshold } }
      : {}),
  };
}

export function bedrockRatesOf(key: string): BedrockRates | undefined {
  return BEDROCK_RATES[key];
}

type Rates = Pick<ModelPrice, "input" | "output" | "cachedInput" | "cacheWrite">;

/** Each rate times `factor`, without the noise of the float (2 × 1.1 is 2.2). */
function times({ input, output, cachedInput, cacheWrite }: Rates, factor: number): Rates {
  const rate = (usd: number) => Number((usd * factor).toFixed(9));
  return {
    input: rate(input),
    output: rate(output),
    ...(cachedInput === undefined ? {} : { cachedInput: rate(cachedInput) }),
    ...(cacheWrite === undefined ? {} : { cacheWrite: rate(cacheWrite) }),
  };
}
