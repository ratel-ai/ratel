"use server";

import { onboardingDraftScope } from "@/lib/console/onboarding/flow/draft-scope";
import { getLogger } from "@/lib/platform/logger";
import { reportServerException } from "@/lib/platform/telemetry";
import { type AlertDraftResult, draftAlert } from "@/lib/views/alerts/draft-actions";

const logger = getLogger("alerts/draft-actions");

/**
 * An alert drafted from the person's words (the onboarding alert step). It saves nothing: the
 * step shows the draft, and the person adds it with `changeAlertAction`.
 */
export async function draftAlertAction(
  projectId: string,
  words: string,
): Promise<AlertDraftResult> {
  const scope = await onboardingDraftScope(projectId);
  if (typeof scope === "string") return { status: "invalid", message: scope };
  try {
    return await draftAlert({
      projectId: scope.project.id,
      actor: scope.user.externalId,
      surface: "console",
      words: String(words ?? ""),
    });
  } catch (err) {
    logger.error({ err }, "alert draft failed");
    reportServerException(err, "system:alerts", { operation: "alert_draft" });
    return { status: "failed", message: "Could not draft the alert. Try again." };
  }
}
