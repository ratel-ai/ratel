import { z } from "zod";
import { authDistinctId } from "@/lib/mcp/auth";
import { invalidParams, McpOperationError, notFound } from "@/lib/mcp/errors";
import { projectScoped, uuidParam } from "@/lib/mcp/operations/params";
import { defineOperation, type McpOperation, type OperationContext } from "@/lib/mcp/registry";
import { getProjectById } from "@/lib/platform/projects/queries";
import { type TestFixInput, type TestFixResult, testFixNow } from "@/lib/views/fix-tests/actions";
import { liveTestFixDeps } from "@/lib/views/fix-tests/wiring";
import { type ApplyResult, openPromptEditPullRequest } from "@/lib/views/prompt-edits/apply";
import { proposalIdOf } from "@/lib/views/prompt-edits/fixes";
import { type ProposePayload, queuePromptEdits } from "@/lib/views/prompt-edits/queue";
import { liveApplyDeps } from "@/lib/views/prompt-edits/wiring";

/**
 * Proposed prompt edits as tools (RTL-2303, `fixRequests`): ask Ratel to draft them, and open the
 * pull request of a prompt in code. A Catalog prompt's candidate is published by the approval of
 * its tested fix (`decide_fix_request` with `publish: true`, "Approve & publish"), and restored with
 * `publish_prompt` and a `version`: always an explicit call, as on the fix's panel.
 */

export type PromptEditOperationDeps = {
  queue(projectId: string, payload: ProposePayload): Promise<{ queued: boolean }>;
  openPullRequest(input: {
    projectId: string;
    proposalId: string;
    actor: string;
  }): Promise<ApplyResult>;
  /** Starts the fix's sandbox test (RTL-2304), the action of the panel's Test button. */
  testFix(input: TestFixInput): Promise<TestFixResult>;
};

export const livePromptEditDeps: PromptEditOperationDeps = {
  queue: (projectId, payload) => queuePromptEdits(projectId, payload),
  openPullRequest: (input) => openPromptEditPullRequest(input, liveApplyDeps()),
  testFix: (input) => testFixNow(input, liveTestFixDeps()),
};

const fixIdParam = z
  .string()
  .min(1)
  .max(300)
  .describe("The fix id of a prompt edit, as list_fixes returns it: prompt:<id>.");

export function promptEditOperations(
  deps: PromptEditOperationDeps = livePromptEditDeps,
): McpOperation[] {
  return [
    defineOperation({
      id: "propose_prompt_edits",
      domain: "writes",
      title: "Propose prompt edits",
      description:
        "Ask Ratel to draft minimal prompt edits from the project's failed runs of the last 7 days: one per prompt and failure, only from runs that used the same prompt version, on the live version. Each draft is a fix (kind prompt-edit) with the diff and its runs; the live prompt never changes until a person publishes. redraft drafts again the ones that failed or were refused by the budget. Needs a configured model; a draft costs at most $0.05 of the daily budget.",
      keywords: ["propose prompt edit", "improve prompt", "prompt fix", "redraft prompt"],
      scope: "project",
      mutates: true,
      contentAccess: "required",
      params: z.object({
        ...projectScoped,
        promptId: uuidParam().optional().describe("Only this Catalog prompt."),
        redraft: z.boolean().default(false),
      }),
      async execute(ctx, params) {
        const { queued } = await deps.queue(ctx.projectId, {
          ...(params.promptId ? { promptId: params.promptId } : {}),
          ...(params.redraft ? { redraft: true } : {}),
          requestedBy: actorOf(ctx),
        });
        if (!queued) {
          throw new McpOperationError(
            "forbidden",
            "Prompt edits are not on for this project (fixRequests), or the job could not be queued.",
            { reason: "prompt_edits_off" },
          );
        }
        return {
          data: { queued: true },
          hint: "list_fixes with kind prompt-edit shows the drafts when the job ends; get_job_status follows it.",
        };
      },
    }),
    defineOperation({
      id: "open_prompt_edit_pull_request",
      domain: "writes",
      title: "Open a prompt edit pull request",
      description:
        "For a prompt edit of a prompt in the linked repository's code: open a pull request with the change, on a branch ratel/prompt-edit-<id>. The fix is applying while the pull request is open, never shipped. Without a linked repository, write access or the prompt's text in the agent's folder, the fix is blocked with the reason.",
      keywords: ["prompt pull request", "apply prompt edit", "open pr"],
      scope: "project",
      mutates: true,
      contentAccess: "required",
      params: z.object({ ...projectScoped, fixId: fixIdParam }),
      async execute(ctx, params) {
        const proposalId = proposalIdOf(params.fixId);
        if (!proposalId) throw invalidParams("fixId is not a prompt edit (prompt:<id>).");
        const result = await deps.openPullRequest({
          projectId: ctx.projectId,
          proposalId,
          actor: actorOf(ctx),
        });
        if (!result.ok) throw errorOf(result);
        return {
          data: { status: result.proposal.status, pullRequest: result.proposal.prUrl },
          hint: "Review and merge it in GitHub; then mark_fix_shipped records the release.",
        };
      },
    }),
    defineOperation({
      id: "test_fix",
      domain: "writes",
      title: "Test a fix",
      description:
        "Start the sandbox test of a prompt edit: one run of a sandbox eval with the base version and one with the proposed version, on the same cases, each pinned for its own runs. This tool changes data: it starts sandbox runs within the project's daily budget. Name the eval, or the eval whose last run read the prompt is used. A test of the same fix and eval that runs is returned as it is; one that ended or was refused starts again. It never publishes or approves: get_fix shows the result, its gates and the next action.",
      keywords: ["test fix", "test prompt edit", "baseline candidate", "sandbox test"],
      scope: "project",
      mutates: true,
      contentAccess: "required",
      apiKeyScope: "evals:write",
      params: z.object({
        ...projectScoped,
        fixId: fixIdParam,
        eval: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe("The name or the id of a sandbox eval."),
      }),
      async execute(ctx, params) {
        const organizationId =
          ctx.organizationId ?? (await getProjectById(ctx.projectId))?.organizationId ?? null;
        if (!organizationId) throw notFound("project");
        const result = await deps.testFix({
          projectId: ctx.projectId,
          organizationId,
          fixId: params.fixId,
          ...(params.eval ? { evalName: params.eval } : {}),
          actor: actorOf(ctx),
        });
        if (!result.ok) {
          if (result.error === "not_found") throw notFound("prompt edit");
          throw new McpOperationError("conflict", result.message, { reason: result.error });
        }
        const { test } = result;
        return {
          data: {
            testId: test.id,
            status: test.status,
            started: result.created,
            eval: test.evalName,
            refusal: test.refusalMessage,
          },
          hint:
            test.status === "refused"
              ? `The test did not start: ${test.refusalMessage} Fix this, then call test_fix again.`
              : "get_fix shows the test: its method, its gates and the changed cases, when both runs end.",
        };
      },
    }),
  ];
}

function actorOf(ctx: OperationContext): string {
  return ctx.auth.kind === "project-agent" ? "project-agent" : authDistinctId(ctx.auth);
}

export function errorOf(result: Extract<ApplyResult, { ok: false }>): McpOperationError {
  switch (result.error) {
    case "not_found":
      return notFound("prompt edit");
    case "invalid":
      return invalidParams(result.message);
    case "conflict":
    case "stale":
    case "blocked":
      return new McpOperationError("conflict", result.message, { reason: result.error });
  }
}
