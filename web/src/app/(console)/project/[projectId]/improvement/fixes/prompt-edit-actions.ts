"use server";

import { revalidatePath } from "next/cache";
import {
  openPromptEditPullRequestAsMember,
  type PromptEditActionDeps,
  type PromptEditActionResult,
  publishPromptEditAsMember,
  redraftPromptEditAsMember,
  restorePromptEditAsMember,
  testPromptEditAsMember,
} from "@/lib/agents/fix-requests/prompt-edit-actions";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { getLogger } from "@/lib/platform/logger";
import { getSessionContext } from "@/lib/platform/session";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";

/** A proposed prompt edit's actions on Improvements (RTL-2303): the surface `ui`. */

const logger = getLogger("fixes/prompt-edit-actions");

type Input = { projectId: string; fixId: string };

const deps: PromptEditActionDeps = {
  getSession: getSessionContext,
  findProjectScope: (projectId) => findProjectScope(projectId),
  isRestricted: isRestrictedBySupportSession,
};

async function run(
  name: string,
  input: Input,
  action: (raw: unknown, deps: PromptEditActionDeps) => Promise<PromptEditActionResult>,
): Promise<PromptEditActionResult> {
  try {
    const result = await action(input, deps);
    if (result.ok) revalidatePath(`/project/${input.projectId}/improvement/fixes`);
    return result;
  } catch (err) {
    logger.error({ err, project_id: input.projectId, fix_id: input.fixId }, `${name}_failed`);
    return { ok: false, error: "Could not do that. Try again." };
  }
}

export async function publishPromptEditAction(input: Input): Promise<PromptEditActionResult> {
  return run("prompt_edit_publish", input, publishPromptEditAsMember);
}

export async function restorePromptEditAction(input: Input): Promise<PromptEditActionResult> {
  return run("prompt_edit_restore", input, restorePromptEditAsMember);
}

export async function openPromptEditPullRequestAction(
  input: Input,
): Promise<PromptEditActionResult> {
  return run("prompt_edit_pull_request", input, openPromptEditPullRequestAsMember);
}

export async function redraftPromptEditAction(input: Input): Promise<PromptEditActionResult> {
  return run("prompt_edit_redraft", input, redraftPromptEditAsMember);
}

/** Start the fix's sandbox test (RTL-2304), as `test_fix`. */
export async function testPromptEditAction(input: Input): Promise<PromptEditActionResult> {
  return run("prompt_edit_test", input, testPromptEditAsMember);
}
