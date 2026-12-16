import { type AgentAccessDeps, authorizeAgent } from "@/lib/agents/threads/actions";
import { trackServerEvent } from "@/lib/platform/telemetry";
import { fixRequestsEnabled } from "@/lib/views/fix-requests/gate";
import { type TestFixInput, type TestFixResult, testFixNow } from "@/lib/views/fix-tests/actions";
import { liveTestFixDeps } from "@/lib/views/fix-tests/wiring";
import {
  type ApplyDeps,
  type ApplyResult,
  openPromptEditPullRequest,
  publishPromptEdit,
  restorePromptEdit,
} from "@/lib/views/prompt-edits/apply";
import { proposalIdOf } from "@/lib/views/prompt-edits/fixes";
import { type ProposePayload, queuePromptEdits } from "@/lib/views/prompt-edits/queue";
import { getProposal } from "@/lib/views/prompt-edits/store";
import { liveApplyDeps } from "@/lib/views/prompt-edits/wiring";

/**
 * What a member does with a proposed prompt edit on its fix's panel (RTL-2303): publish the
 * candidate, restore the version it replaced, open the pull request of a prompt in code, or ask
 * for a new draft, and test it in its sandbox eval (RTL-2304). Each is the call of an MCP operation
 * (`publish_prompt`, `open_prompt_edit_pull_request`, `propose_prompt_edits`, `test_fix`). The member needs write access to the
 * project (no support session) and `fixRequests` on.
 */

export interface PromptEditActionDeps extends AgentAccessDeps {
  enabled?(subject: { projectId: string; organizationId: string; actor: string }): Promise<boolean>;
  apply?(): ApplyDeps;
  queue?(projectId: string, payload: ProposePayload): Promise<{ queued: boolean }>;
  testFix?(input: TestFixInput): Promise<TestFixResult>;
}

export type PromptEditActionResult =
  | { ok: true; status: string; prUrl?: string | null }
  | { ok: false; error: string };

type Act = "publish" | "restore" | "pull_request";

const RUN: Record<Act, typeof publishPromptEdit> = {
  publish: publishPromptEdit,
  restore: restorePromptEdit,
  pull_request: openPromptEditPullRequest,
};

export function publishPromptEditAsMember(raw: unknown, deps: PromptEditActionDeps) {
  return act("publish", raw, deps);
}

export function restorePromptEditAsMember(raw: unknown, deps: PromptEditActionDeps) {
  return act("restore", raw, deps);
}

export function openPromptEditPullRequestAsMember(raw: unknown, deps: PromptEditActionDeps) {
  return act("pull_request", raw, deps);
}

/** A new draft of the fix's prompt, on the live version: the job replaces a failed draft. */
export async function redraftPromptEditAsMember(
  raw: unknown,
  deps: PromptEditActionDeps,
): Promise<PromptEditActionResult> {
  const checked = await check(raw, deps);
  if (!checked.ok) return checked;
  const { subject, proposalId } = checked;
  const proposal = await getProposal(subject.projectId, proposalId);
  if (!proposal) return { ok: false, error: "This prompt edit does not exist." };
  const queue = deps.queue ?? ((projectId, payload) => queuePromptEdits(projectId, payload));
  const { queued } = await queue(subject.projectId, {
    redraft: true,
    ...(proposal.promptId ? { promptId: proposal.promptId } : {}),
    requestedBy: subject.actor,
  });
  return queued
    ? { ok: true, status: "queued" }
    : { ok: false, error: "The draft could not be queued. Try again." };
}

/**
 * Test the fix now (RTL-2304): its sandbox test on the eval that covers the prompt, or again after
 * a refusal. It never publishes and never approves.
 */
export async function testPromptEditAsMember(
  raw: unknown,
  deps: PromptEditActionDeps,
): Promise<PromptEditActionResult> {
  const checked = await check(raw, deps);
  if (!checked.ok) return checked;
  const { subject } = checked;
  const input = raw as { fixId: string };
  const testFix = deps.testFix ?? ((one) => testFixNow(one, liveTestFixDeps()));
  const result = await testFix({
    projectId: subject.projectId,
    organizationId: subject.organizationId,
    fixId: input.fixId,
    actor: subject.actor,
  });
  if (!result.ok) return { ok: false, error: result.message };
  await trackServerEvent(
    "fix_test_started",
    { externalId: subject.actor, orgId: subject.organizationId, projectId: subject.projectId },
    { object_action: "fix_test_started", created: result.created, surface: "fixes" },
  );
  return { ok: true, status: result.test.status };
}

async function act(
  what: Act,
  raw: unknown,
  deps: PromptEditActionDeps,
): Promise<PromptEditActionResult> {
  const checked = await check(raw, deps);
  if (!checked.ok) return checked;
  const { subject, proposalId } = checked;
  const result: ApplyResult = await RUN[what](
    { projectId: subject.projectId, proposalId, actor: subject.actor },
    (deps.apply ?? liveApplyDeps)(),
  );
  if (!result.ok) return { ok: false, error: result.message };
  await trackServerEvent(
    "prompt_edit_applied",
    { externalId: subject.actor, orgId: subject.organizationId, projectId: subject.projectId },
    { object_action: "prompt_edit_applied", action: what, surface: "fixes" },
  );
  return { ok: true, status: result.proposal.status, prUrl: result.proposal.prUrl };
}

async function check(
  raw: unknown,
  deps: PromptEditActionDeps,
): Promise<
  | {
      ok: true;
      subject: { projectId: string; organizationId: string; actor: string };
      proposalId: string;
    }
  | { ok: false; error: string }
> {
  const input = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const access = await authorizeAgent(input.projectId, deps, { write: true });
  if (!access.ok) return access;
  const enabled = deps.enabled ?? ((who) => fixRequestsEnabled(who));
  if (!(await enabled(access.subject)))
    return { ok: false, error: "Prompt edits are not on here." };
  const proposalId = typeof input.fixId === "string" ? proposalIdOf(input.fixId) : null;
  if (!proposalId) return { ok: false, error: "The request is invalid." };
  return { ok: true, subject: access.subject, proposalId };
}
