import { type Config, getConfig } from "@/config";
import { choiceClient } from "./choice";
import { preferredDecisionEngine, resolveDecisionEngine, usdPerInputToken } from "./engine";
import type { JudgeEngine, JudgeFraming } from "./judge";
import { judgeEngineOver, openaiJudgeEngine } from "./openai-judge";
import { DECISION_VENDORS, type DecisionVendorName } from "./vendors";

/**
 * The judge this deployment's decision vendor gives a surface (ADR-0018 §10): the match-quality
 * judge, the workflow decisions and the topic placement all build theirs here, so one setting
 * moves all three. Null when no engine is usable; the surface then reports itself as not
 * measured.
 */

/** The threshold of an engine whose confidence is a score, not yet measured against an answer key. */
export const UNMEASURED_MIN_CONFIDENCE = 0.9;

/**
 * The thresholds measured against an answer key, by exact model id: another release of the same
 * vendor is not in the table, so it goes back to {@link UNMEASURED_MIN_CONFIDENCE}. OpenAI's own is
 * in `openai-judge.ts`.
 *
 * `levanto-sage-2.1`, measured on 2026-12-24 beside OpenAI's `gpt-6-luna` at the same 0.8. Each
 * figure is the share answered / the share of those answers that agrees with the key:
 * - tool choice, 500 questions: 80.0% / 95.8% (OpenAI 74.8% / 94.7%). At 0.6 Sage agrees on 91.3%;
 *   at 0.9 it answers only 65.8%.
 * - health workflows, 58 questions: 88% / 96% (OpenAI 90% / 100%).
 * - topics, 60 questions: 95% / 100% (OpenAI 93% / 98%).
 * Limits: the questions are synthetic, there was one run, and the last two sets are small.
 */
const MEASURED_MIN_CONFIDENCE: ReadonlyMap<string, number> = new Map([["levanto-sage-2.1", 0.8]]);

export interface JudgeOptions {
  /** What the questions are for, on each `model_call` log line. */
  feature: string;
  /** Another question than the tuned tool-search one. */
  framing?: JudgeFraming;
  /** The most input tokens one run may spend. Absent is the engine's own default. */
  maxInputTokens?: number;
  /**
   * The decision vendor of the organization the questions are about (`providersFor`, ADR-0034);
   * null for none. Absent, the one the settings name.
   */
  vendor?: DecisionVendorName | null;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * The threshold the settings give a vendor: its own in `DECISION_MIN_CONFIDENCE_BY_VENDOR`, else
 * `DECISION_MIN_CONFIDENCE` when it is the vendor the deployment names (a threshold measured on one
 * vendor says nothing about another), else undefined for the model's own.
 */
export function minConfidenceFor(name: DecisionVendorName, config: Config): number | undefined {
  const { minConfidence, minConfidenceByVendor } = config.decisions;
  const own = minConfidenceByVendor?.[name];
  if (own !== undefined) return own;
  return name === preferredDecisionEngine(config) ? minConfidence : undefined;
}

export function judgeFromConfig(
  config: Config = getConfig(),
  options: JudgeOptions,
): JudgeEngine | null {
  const resolved = resolveDecisionEngine(config, options.vendor);
  if (!resolved) return null;
  const minConfidence = minConfidenceFor(resolved.name, config);
  const shared = {
    ...(options.framing ? { framing: options.framing } : {}),
    ...(options.maxInputTokens === undefined ? {} : { maxInputTokens: options.maxInputTokens }),
  };

  if (resolved.name !== "openai") {
    const client = choiceClient({
      vendor: resolved.name,
      baseUrl: resolved.baseUrl,
      // The resolver gives no engine without a model for this one.
      model: resolved.model ?? "",
      ...(resolved.apiKey ? { apiKey: resolved.apiKey } : {}),
      fetchImpl: options.fetchImpl,
      sleep: options.sleep,
      retryRateLimit: true,
      feature: options.feature,
    });
    return judgeEngineOver(client, client.model, {
      ...shared,
      minConfidence:
        minConfidence ?? MEASURED_MIN_CONFIDENCE.get(client.model) ?? UNMEASURED_MIN_CONFIDENCE,
      usdPerInputToken: usdPerInputToken(resolved.name, config),
      label: DECISION_VENDORS[resolved.name].label,
    });
  }

  return openaiJudgeEngine({
    apiKey: resolved.apiKey,
    baseUrl: resolved.baseUrl,
    model: resolved.model,
    feature: options.feature,
    fetchImpl: options.fetchImpl,
    sleep: options.sleep,
    ...shared,
    ...(minConfidence === undefined ? {} : { minConfidence }),
  });
}
