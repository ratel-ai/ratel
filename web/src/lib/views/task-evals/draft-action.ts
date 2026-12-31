import { parseProjectUuid } from "@/lib/console/scope/cookie";
import { withProjectLogContext } from "@/lib/platform/project-log-context";
import type { TaskEvalActionDeps } from "./actions";
import type { TestProposal } from "./test-proposal";

export type DraftTestResult = { ok: true; proposal: TestProposal } | { ok: false; error: string };
export type DraftTestActionDeps = Pick<TaskEvalActionDeps, "getSession" | "findProjectScope"> & {
  draft(projectId: string, taskId: string, turnId: string, actor: string): Promise<TestProposal>;
};

/** Require membership before a model call. */
export async function draftTaskTest(
  raw: unknown,
  deps: DraftTestActionDeps,
): Promise<DraftTestResult> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return { ok: false, error: "The run settings are invalid." };
  const value = raw as Record<string, unknown>;
  const projectId = typeof value.projectId === "string" ? parseProjectUuid(value.projectId) : null;
  const turnId = typeof value.turnId === "string" ? parseProjectUuid(value.turnId) : null;
  const taskId = typeof value.taskId === "string" ? value.taskId.trim() : "";
  if (!projectId || !turnId || !taskId || taskId.length > 500)
    return { ok: false, error: "The run settings are invalid." };
  const session = await deps.getSession();
  if (!session) return { ok: false, error: "Sign in to draft a test." };
  const scope = await deps.findProjectScope(projectId, session.user.id);
  if (!scope) return { ok: false, error: "You cannot edit this project's evals." };
  const actor = session.user.externalId;
  const proposal = await withProjectLogContext(scope.project.id, () =>
    deps.draft(scope.project.id, taskId, turnId, actor),
  );
  return { ok: true, proposal };
}
