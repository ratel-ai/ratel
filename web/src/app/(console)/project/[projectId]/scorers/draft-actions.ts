"use server";

import { onboardingDraftScope } from "@/lib/console/onboarding/flow/draft-scope";
import { getLogger } from "@/lib/platform/logger";
import { reportServerException } from "@/lib/platform/telemetry";
import { draftScorer, type ScorerDraftResult } from "@/lib/views/scorers/draft-actions";

const logger = getLogger("scorers/draft-actions");

/**
 * A scorer drafted from the person's words (the onboarding scorer step). It saves nothing: the
 * step shows the criteria, and the person adds the scorer with `changeScorerAction`.
 */
export async function draftScorerAction(
  projectId: string,
  words: string,
): Promise<ScorerDraftResult> {
  const scope = await onboardingDraftScope(projectId);
  if (typeof scope === "string") return { status: "invalid", message: scope };
  try {
    return await draftScorer({
      projectId: scope.project.id,
      actor: scope.user.externalId,
      surface: "console",
      words: String(words ?? ""),
    });
  } catch (err) {
    logger.error({ err }, "scorer draft failed");
    reportServerException(err, "system:scorers", { operation: "scorer_draft" });
    return { status: "failed", message: "Could not draft the scorer. Try again." };
  }
}
