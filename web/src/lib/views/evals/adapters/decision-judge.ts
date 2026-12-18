import { EVAL_JUDGE_FEATURE, type EvalJudgePort } from "@/lib/contracts/eval-judge";
import { type ProviderChoice, providersFor } from "@/lib/platform/provider-routing";
import {
  type ResolvedDecisionEngine,
  resolveDecisionEngine,
  usdPerInputToken,
} from "@/lib/readings/decisions/engine";
import { decisionClient } from "@/lib/readings/decisions/openai";
import type { DecisionVendorName } from "@/lib/readings/decisions/vendors";

/**
 * The core's judge: the configured decision engine, the vendor of the subject's organization
 * (ADR-0032). With none, there is no judge and no call. It asks the engine directly, not through
 * the `JudgeEngine` of the readings: that one frames its case as a search query and returns no
 * usage, which the budget needs.
 */
export function createDecisionJudge(
  engine: (vendor?: DecisionVendorName | null) => ResolvedDecisionEngine | null = (vendor) =>
    resolveDecisionEngine(undefined, vendor),
  fetchImpl?: typeof fetch,
  providersOf: (organizationId: string) => Promise<ProviderChoice> = providersFor,
): EvalJudgePort {
  return {
    async judgeFor(subject) {
      const { decisions } = await providersOf(subject.organizationId);
      const resolved = engine(decisions);
      if (!resolved) return null;
      const client = decisionClient({
        apiKey: resolved.apiKey,
        baseUrl: resolved.baseUrl,
        feature: EVAL_JUDGE_FEATURE,
        timeoutMs: 10_000,
        // The usage of a failed attempt is unknown, so it is not tried again.
        attempts: 1,
        ...(fetchImpl ? { fetchImpl } : {}),
      });
      return {
        provider: "openai",
        model: client.model,
        payer: "ratel",
        usdPerInputToken: usdPerInputToken(resolved.name),
        async ask(request) {
          const { answer, inputTokens } = await client.ask(request);
          return { answer: answer === "refusal" ? null : answer, inputTokens };
        },
      };
    },
  };
}
