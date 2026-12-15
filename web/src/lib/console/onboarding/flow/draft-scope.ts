import { onboardingFlowEnabled } from "@/lib/console/onboarding/flow/gate";
import { findProjectScope, type ProjectScope } from "@/lib/console/scope/project-scope";
import { isDbConfigured } from "@/lib/platform/db/client";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";

/**
 * Who may ask the project agent's model for a draft from the onboarding flow: a member of the
 * project, not a support session (a draft is a model call), with `onboardingFlow` on for them, as
 * the MCP tools `draft_alert` and `draft_scorer` exist only with the onboarding tools. Else why not.
 */
export async function onboardingDraftScope(projectId: string): Promise<ProjectScope | string> {
  if (!isDbConfigured()) return "No database is connected.";
  const scope = await findProjectScope(projectId);
  if (!scope) return "You cannot read this project.";
  if (await isRestrictedBySupportSession()) return "A support session cannot ask for a draft.";
  const on = await onboardingFlowEnabled({
    organizationId: scope.project.organizationId,
    projectId: scope.project.id,
    actor: scope.user.externalId,
  });
  return on ? scope : "You cannot read this project.";
}
