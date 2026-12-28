"use server";

import { revalidatePath } from "next/cache";
import {
  decideFixRequestAsMember,
  type FixRequestActionResult,
} from "@/lib/agents/fix-requests/actions";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { getLogger } from "@/lib/platform/logger";
import { getSessionContext } from "@/lib/platform/session";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";

/** A fix's request on Improvements (RTL-2302): the surface `ui`. */

const logger = getLogger("fixes/request-actions");

export async function decideFixRequestAction(input: {
  projectId: string;
  requestId: string;
  outcome: "approved" | "rejected" | "input_given" | "handed_off";
  input?: string;
  expectedKey?: string;
  /** "Approve & publish" of a tested Catalog prompt edit. */
  publish?: boolean;
}): Promise<FixRequestActionResult> {
  try {
    const result = await decideFixRequestAsMember(input, {
      getSession: getSessionContext,
      findProjectScope: (projectId) => findProjectScope(projectId),
      isRestricted: isRestrictedBySupportSession,
      // The member's current role in the project's organization.
      approver: async ({ projectId }) => {
        const scope = await findProjectScope(projectId);
        return scope ? { kind: "member", role: scope.role } : null;
      },
    });
    if (result.ok) {
      revalidatePath(`/project/${input.projectId}/improvement/fixes`);
      // The request's card on the Overview shows the same decision.
      revalidatePath(`/project/${input.projectId}`);
    }
    return result;
  } catch (err) {
    logger.error(
      { err, project_id: input.projectId, request_id: input.requestId },
      "fix_request_decide_failed",
    );
    return { ok: false, error: "Could not do that. Try again." };
  }
}
