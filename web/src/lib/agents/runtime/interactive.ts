import {
  APPROVAL_POLL_MS,
  APPROVAL_TIMEOUT_MS,
  type ApprovalStore,
  type ApprovalWaitDeps,
} from "@/lib/agents/threads/approvals";
import type { ThreadStore } from "@/lib/agents/threads/store";
import type { AgentThread } from "@/lib/agents/threads/types";
import { getLogger } from "@/lib/platform/logger";
import { projectAgentSystemPrompt } from "./prompt";
import type { RunDeps } from "./run";

/**
 * The run of an interactive thread (plan decisions floating-agent-interactive and
 * interactive-acts-directly): a member works with the agent on a console page. The agent answers
 * in the thread, short and direct, and makes no card. An `act` call waits for the member's
 * approval in the thread (`threads/approvals.ts`); the approvals still pending when the run ends
 * expire.
 */

const log = getLogger("agents.interactive");

export const INTERACTIVE_PROMPT = `
## Working with the member, live

One member works with you now on a console page, in a thread that only they see. Answer them here, short and direct: they read it in a small chat beside the page. Make no card. When a change is needed, call its operation with invoke_tool: the call waits for the member's approval in this thread, and you get its result, or that they denied it. When they deny it, nothing changed: say so and go on without it.`;

/** The run deps that make a run interactive, over the deps every run shares. */
export function interactiveRunDeps(
  shared: Pick<RunDeps, "onFinish">,
  approvals: Pick<ApprovalStore, "expireRun">,
): Pick<RunDeps, "systemPrompt" | "onFinish"> {
  return {
    systemPrompt: (memoryBlock) =>
      `${projectAgentSystemPrompt(memoryBlock)}\n${INTERACTIVE_PROMPT}`,
    onFinish: async (thread, outcome) => {
      await shared.onFinish?.(thread, outcome);
      if (!thread.runJobId) return;
      const expired = await approvals.expireRun(thread.id, thread.runJobId);
      if (expired > 0) log.info({ thread_id: thread.id, expired }, "agent_approvals_expired");
    },
  };
}

/** What the wait for an approval needs, wired to the run's thread and the real clock. */
export function approvalWaitDeps(
  thread: AgentThread,
  runJobId: string,
  threads: Pick<ThreadStore, "appendMessage" | "heartbeat">,
  approvals: ApprovalStore,
  redact: ApprovalWaitDeps["redact"],
): ApprovalWaitDeps {
  return {
    thread,
    runJobId,
    approvals,
    threads,
    redact,
    timeoutMs: APPROVAL_TIMEOUT_MS,
    pollMs: APPROVAL_POLL_MS,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
  };
}
