import { type Config, getConfig } from "@/config";
import { getLogger } from "@/lib/platform/logger";
import { behindGateway, budgetCostFor, priceOverrides } from "@/lib/readings/models/prices";
import {
  OPENAI_DECISIONS_MODEL,
  OPENAI_DEFAULT_BASE_URL,
  OPENAI_USD_PER_INPUT_TOKEN,
} from "./openai";
import { DECISION_VENDORS, type DecisionVendorName, decisionVendorNamed } from "./vendors";

/**
 * Which decision model answers the closed-set questions: the match-quality judge, Agent
 * health's workflow decisions, the topics placement. Without a usable vendor none runs and
 * every feature that would ask one reports itself as not measured.
 *
 * `decisions.vendor` (DECISION_PROVIDER) names the vendor (ADR-0018 §9, `vendors.ts`): `openai`,
 * `typesafe`, `levanto`, `google`, or `custom` for another server that speaks the System One
 * format. Each has its own key; `decisions.apiKey` is ahead of it, `decisions.model` names another
 * model, and `decisions.baseUrl` another address. A named vendor is used or nothing is, a name the
 * table does not have selects nothing, and a vendor's key is sent to that vendor only.
 *
 * Unset is OpenAI's Decisions API with `openai.apiKey` (OPENAI_API_KEY) and `openai.baseUrl`, as
 * before. `openai.decisionEngine` (DECISION_ENGINE) is the private edition's setting for its own
 * calls: here it selects nothing, and any name but `openai` is warned about once.
 *
 * A call for an organization names its vendor (`vendor`, from the provider routing, ADR-0034):
 * `null` is none, and undefined is the vendor the settings name. `decisions.apiKey`,
 * `decisions.baseUrl` and `decisions.model` belong to the vendor the settings name, so another
 * vendor named for an organization is reached with its own key, address and model only. Sage's own
 * address is `vendors.sageBaseUrl` (SAGE_BASE_URL) in both cases.
 */

export type DecisionEngineName = DecisionVendorName;

export const DEFAULT_DECISION_ENGINE: DecisionEngineName = "openai";

const logger = getLogger("decisions/engine");
let warnedUnknown = false;

export interface ResolvedDecisionEngine {
  name: DecisionEngineName;
  /** Empty for a custom server that asks for none. */
  apiKey: string;
  baseUrl: string;
  /** The model the deployment names. Absent leaves the OpenAI engine's own default. */
  model?: string;
}

/** The vendor the settings name; null for a name that is not a vendor. */
export function preferredDecisionEngine(
  config: Pick<Config, "openai" | "decisions"> = getConfig(),
): DecisionEngineName | null {
  const named = config.decisions.vendor;
  if (named !== undefined) return decisionVendorNamed(named)?.name ?? null;
  const legacy = config.openai.decisionEngine?.toLowerCase();
  if (legacy !== undefined && legacy !== DEFAULT_DECISION_ENGINE && !warnedUnknown) {
    warnedUnknown = true;
    logger.warn(
      { engine: legacy, using: DEFAULT_DECISION_ENGINE },
      "DECISION_ENGINE selects nothing here; name the vendor in DECISION_PROVIDER",
    );
  }
  return DEFAULT_DECISION_ENGINE;
}

/**
 * The vendor to ask and where it is, or null when none is usable. `vendor`: the one the
 * organization's provider routing names (null for none); undefined, the one the settings name.
 */
export function resolveDecisionEngine(
  config: Config = getConfig(),
  vendor?: DecisionEngineName | null,
): ResolvedDecisionEngine | null {
  const { openai } = config;
  const name = vendor === undefined ? preferredDecisionEngine(config) : vendor;
  if (!name) return null;
  const listed = DECISION_VENDORS[name];
  const own = ownSettings(name, config);
  const ownUrl = own.baseUrl;
  const ownKey = own.apiKey;
  // A vendor's key is not sent to another address.
  const apiKey = ownKey ?? (ownUrl ? undefined : listed.key?.(config));
  const ownModel = own.model;

  if (name === "openai") {
    if (!apiKey) return null;
    const legacyUrl = ownKey ? undefined : openai.baseUrl;
    const model = ownModel ?? openai.decisionsModel;
    return {
      name,
      apiKey,
      baseUrl: ownUrl ?? legacyUrl ?? OPENAI_DEFAULT_BASE_URL,
      ...(model ? { model } : {}),
    };
  }
  const baseUrl = ownUrl ?? listed.ownBaseUrl?.(config) ?? listed.baseUrl;
  const model = ownModel ?? listed.model;
  if (!baseUrl || !model) return null;
  // Only a server the deployment runs may ask for no key.
  if (!apiKey && name !== "custom") return null;
  return { name, apiKey: apiKey ?? "", baseUrl, model };
}

/** True when a decision vendor can be asked: `vendor` as `resolveDecisionEngine` takes it. */
export function decisionEngineConfigured(
  config: Config = getConfig(),
  vendor?: DecisionEngineName | null,
): boolean {
  return resolveDecisionEngine(config, vendor) !== null;
}

/**
 * The price per input token of the model `resolveDecisionEngine` gives this vendor, for turning a
 * dollar cap into a token cap: `modelVendor.prices` for a model it names, else the vendor's list
 * price, else what the text features' budgets count for the model (`budgetCostFor`), which is the
 * fallback rate for a model nothing prices.
 */
export function usdPerInputToken(name: DecisionEngineName, config: Config = getConfig()): number {
  const vendor = DECISION_VENDORS[name];
  const openai = name === "openai";
  const listedModel = openai ? OPENAI_DECISIONS_MODEL : vendor.model;
  const model =
    ownSettings(name, config).model ??
    (openai ? config.openai.decisionsModel : undefined) ??
    listedModel;
  const listed = openai ? OPENAI_USD_PER_INPUT_TOKEN : vendor.usdPerInputToken;
  // A gateway's `openai/model` costs what the model behind it does, unless it has its own price.
  const behind = model ? behindGateway(model) : null;
  const overrides = priceOverrides(config);
  const own = overrides[model ?? ""] ?? overrides[behind ?? ""];
  if (own) return own.input / 1_000_000;
  // A vendor's price is its own model's; another model it serves may cost more.
  if (listed !== undefined && (behind ?? model) === listedModel) return listed;
  // Below every long-context threshold, and enough tokens to lose nothing to the rounding.
  const inputTokens = 100_000;
  return budgetCostFor(model ?? "", { inputTokens, outputTokens: 0 }, config) / inputTokens;
}

/** `decisions.*` for the vendor the settings name; nothing for another vendor. */
function ownSettings(name: DecisionEngineName, config: Config): Partial<Config["decisions"]> {
  return name === preferredDecisionEngine(config) ? config.decisions : {};
}
