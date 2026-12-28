import { EVAL_JUDGE_FEATURE, type EvalJudgePort } from "@/lib/contracts/eval-judge";
import { type ProviderChoice, providersFor } from "@/lib/platform/provider-routing";
import { engineClient } from "@/lib/readings/decisions/client";
import {
  type ResolvedDecisionEngine,
  resolveDecisionEngine,
  usdPerInputToken,
} from "@/lib/readings/decisions/engine";
import type { DecisionVendorName } from "@/lib/readings/decisions/vendors";

/**
 * The core's judge: the configured decision engine, the vendor of the subject's organization
 * (ADR-0034). With none, there is no judge and no call. It asks the engine directly, not through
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
      const client = engineClient(resolved, {
        feature: EVAL_JUDGE_FEATURE,
        timeoutMs: 10_000,
        // The usage of a failed attempt is unknown, so it is not tried again.
        attempts: 1,
        fetchImpl,
      });
      return {
        provider: client.provider,
        model: client.model,
        payer: "ratel",
        usdPerInputToken: usdPerInputToken(resolved.name),
        ask: client.ask,
      };
    },
  };
}
