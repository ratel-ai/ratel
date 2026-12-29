"use server";

import { revalidatePath } from "next/cache";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { getLogger } from "@/lib/platform/logger";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import { harnessHref } from "@/lib/views/harness/paths";
import {
  type StartHarnessAnswer,
  type StartHarnessInput,
  startHarnessRunAsMember,
} from "@/lib/views/harness/start-as-member";
import { liveStartDeps } from "@/lib/views/harness/wiring";

const logger = getLogger("harness/actions");

/** Starts a run (ADR-0039), as `start_harness_run`. The switch is checked by the start itself. */
export async function startHarnessRunAction(input: StartHarnessInput): Promise<StartHarnessAnswer> {
  try {
    const answer = await startHarnessRunAsMember(input, {
      findScope: async (projectId) => {
        const scope = await findProjectScope(projectId);
        return (
          scope && {
            projectId: scope.project.id,
            organizationId: scope.organization.id,
            userId: scope.user.externalId,
          }
        );
      },
      isRestricted: isRestrictedBySupportSession,
      start: liveStartDeps,
    });
    if (answer.ok) revalidatePath(harnessHref(input.projectId));
    return answer;
  } catch (err) {
    logger.error({ err, project_id: input?.projectId }, "harness_run_start_failed");
    return { ok: false, message: "The run did not start. Try again." };
  }
}
