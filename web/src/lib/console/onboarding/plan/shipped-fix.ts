import type { OnboardingShippedFix } from "@/lib/contracts/onboarding-plan";
import { type FixMeasured, weekly } from "@/lib/views/fixes/session-effect";

/**
 * What a shipped fix changed, from one reading of the Fixes page: its sentence, and the same result
 * as figures for a card that says it large. The figures are the ones the page says, in its words.
 */
export function shippedFixResult(
  measured: FixMeasured | null | undefined,
): Required<Pick<OnboardingShippedFix, "measured" | "result">> {
  if (!measured) return { measured: null, result: null };
  const { verdict, sentence, target, before, since } = measured;
  return {
    measured: sentence,
    result: target
      ? { verdict, before: target.before, since: target.since, unit: target.measure }
      : {
          verdict,
          before: before && weekly(before.perWeek),
          since: since && weekly(since.perWeek),
          unit: "times a week",
        },
  };
}
