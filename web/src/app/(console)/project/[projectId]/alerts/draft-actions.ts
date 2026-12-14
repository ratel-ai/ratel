"use server";

import { findProjectScope } from "@/lib/console/scope/project-scope";
import { isDbConfigured } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import { reportServerException } from "@/lib/platform/telemetry";
import { type AlertDraftResult, draftAlert } from "@/lib/views/alerts/draft-actions";

const logger = getLogger("alerts/draft-actions");

/**
 * An alert drafted from the person's words (the onboarding alert step). It saves nothing: the
 * step shows the draft, and the person adds it with `changeAlertAction`. A support session reads
 * only: it may not ask, since a draft is a model call.
 */
export async function draftAlertAction(
  projectId: string,
  words: string,
): Promise<AlertDraftResult> {
  if (!isDbConfigured()) return { status: "invalid", message: "No database is connected." };
  const scope = await findProjectScope(projectId);
  if (!scope) return { status: "invalid", message: "You cannot read this project." };
  if (await isRestrictedBySupportSession())
    return { status: "invalid", message: "A support session cannot ask for a draft." };
  try {
    return await draftAlert({
      projectId: scope.project.id,
      actor: scope.user.externalId,
      words: String(words ?? ""),
    });
  } catch (err) {
    logger.error({ err }, "alert draft failed");
    reportServerException(err, "system:alerts", { operation: "alert_draft" });
    return { status: "failed", message: "Could not draft the alert. Try again." };
  }
}
