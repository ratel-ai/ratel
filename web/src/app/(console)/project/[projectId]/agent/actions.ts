"use server";

import { invalidateAgentViews } from "@/lib/agents/invalidate";
import {
  finishPageCommand,
  listPageCommands,
  type PageCommandDeps,
  type PageCommandView,
} from "@/lib/agents/page/actions";
import { createDrizzleUiCommandStore } from "@/lib/agents/page/commands";
import {
  type AgentActionDeps,
  askAgentInBackground,
  askAgentInteractively,
  listAgentThreads,
  readAgentThread,
  sendAgentMessage,
  type ThreadFilter,
} from "@/lib/agents/threads/actions";
import { approveAgentAction, denyAgentAction } from "@/lib/agents/threads/approval-actions";
import { approvalActionDeps } from "@/lib/agents/threads/approval-wiring";
import { createDrizzleApprovalStore } from "@/lib/agents/threads/approvals";
import {
  type ApprovalDto,
  approvalDto,
  type MessageDto,
  messageDto,
  type ThreadDto,
  threadDto,
} from "@/lib/agents/threads/dto";
import { createDrizzleThreadStore } from "@/lib/agents/threads/store";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { scheduleProjectDrain } from "@/lib/jobs/route-helpers";
import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { getSessionContext } from "@/lib/platform/session";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";

const logger = getLogger("agents/actions");

/** The approve and deny actions: the approver's current role in the project's organization. */
function approvalDeps() {
  const { getSession, findProjectScope: scopeOf, isRestricted } = deps();
  return approvalActionDeps(
    { getSession, findProjectScope: scopeOf, isRestricted },
    async ({ projectId }) => {
      const scope = await findProjectScope(projectId);
      return scope ? { kind: "member", role: scope.role } : null;
    },
  );
}

function deps(): AgentActionDeps {
  return {
    getSession: getSessionContext,
    findProjectScope: (projectId) => findProjectScope(projectId),
    isRestricted: isRestrictedBySupportSession,
    store: createDrizzleThreadStore(getDb()),
    approvals: createDrizzleApprovalStore(getDb()),
    scheduleRun: (projectId) => scheduleProjectDrain(projectId),
  };
}

export type SendActionResult =
  | { ok: true; threadId: string; started: boolean }
  | { ok: false; error: string };

/** Send a message to the project's agent; a new thread without `threadId`. */
export async function sendAgentMessageAction(input: {
  projectId: string;
  threadId?: string;
  text: string;
}): Promise<SendActionResult> {
  try {
    const sent = await sendAgentMessage(input, deps());
    if (sent.ok) invalidateAgentViews(input.projectId);
    return sent.ok ? { ok: true, threadId: sent.threadId, started: sent.started } : sent;
  } catch (error) {
    logger.error({ err: error, project_id: input.projectId }, "agent_message_failed");
    return { ok: false, error: "Could not send the message. Try again." };
  }
}

/**
 * Ask the project's agent in the background: a private thread whose run ends with one card for
 * the member. Returns the thread, so the caller can show the work and open it.
 */
export async function askAgentInBackgroundAction(input: {
  projectId: string;
  text: string;
}): Promise<SendActionResult> {
  try {
    const asked = await askAgentInBackground(input, deps());
    if (asked.ok) invalidateAgentViews(input.projectId);
    return asked.ok ? { ok: true, threadId: asked.threadId, started: asked.started } : asked;
  } catch (error) {
    logger.error({ err: error, project_id: input.projectId }, "agent_ask_failed");
    return { ok: false, error: "Could not ask the agent. Try again." };
  }
}

/**
 * Work with the project's agent on this page: a message in an interactive thread that only the
 * member sees (a new one without `threadId`). The answer is in the thread, with no card.
 */
export async function askAgentInteractivelyAction(input: {
  projectId: string;
  threadId?: string;
  text: string;
  /** The page in view (`PageContext`); the server keeps it only when it is of this project. */
  page?: unknown;
}): Promise<SendActionResult> {
  try {
    const asked = await askAgentInteractively(input, deps());
    if (asked.ok) invalidateAgentViews(input.projectId);
    return asked.ok ? { ok: true, threadId: asked.threadId, started: asked.started } : asked;
  } catch (error) {
    logger.error({ err: error, project_id: input.projectId }, "agent_interactive_failed");
    return { ok: false, error: "Could not ask the agent. Try again." };
  }
}

export type ApprovalActionResult =
  | { ok: true; approval: ApprovalDto }
  | { ok: false; error: string };

/** Approve a change the agent waits on: it runs as the Project Agent, with the member as approver. */
export async function approveAgentActionAction(input: {
  projectId: string;
  threadId: string;
  approvalId: string;
}): Promise<ApprovalActionResult> {
  const approved = await approveAgentAction(input, approvalDeps());
  return approved.ok ? { ok: true, approval: approvalDto(approved.approval) } : approved;
}

/** Deny a change the agent waits on: nothing runs. */
export async function denyAgentActionAction(input: {
  projectId: string;
  threadId: string;
  approvalId: string;
}): Promise<ApprovalActionResult> {
  const denied = await denyAgentAction(input, approvalDeps());
  return denied.ok ? { ok: true, approval: approvalDto(denied.approval) } : denied;
}

/** The project's threads, open and closed. */
export async function listAgentThreadsAction(input: {
  projectId: string;
  status?: ThreadFilter;
}): Promise<{ ok: true; threads: ThreadDto[] } | { ok: false; error: string }> {
  const listed = await listAgentThreads(input, deps());
  return listed.ok ? { ok: true, threads: listed.threads.map(threadDto) } : listed;
}

/** One thread with its messages: the chat polls it while the agent works. */
export async function readAgentThreadAction(input: {
  projectId: string;
  threadId: string;
}): Promise<
  | {
      ok: true;
      thread: ThreadDto & { traceId: string | null };
      messages: MessageDto[];
      approvals: ApprovalDto[];
    }
  | { ok: false; error: string }
> {
  const read = await readAgentThread(input, deps());
  if (!read.ok) return read;
  return {
    ok: true,
    thread: { ...threadDto(read.thread), traceId: read.thread.traceId },
    messages: read.messages.map(messageDto),
    approvals: read.approvals.map(approvalDto),
  };
}

/** The pending page commands of the member's interactive thread: the open page runs them. */
export async function takePageCommandsAction(input: {
  projectId: string;
  threadId: string;
}): Promise<{ ok: true; commands: PageCommandView[] } | { ok: false; error: string }> {
  return listPageCommands(input, pageCommandDeps());
}

/** The open page's result of one command, with the page context after it. */
export async function finishPageCommandAction(input: {
  projectId: string;
  threadId: string;
  commandId: string;
  ok: boolean;
  note?: string;
  error?: string;
  page?: unknown;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  return finishPageCommand(input, pageCommandDeps());
}

function pageCommandDeps(): PageCommandDeps {
  const { getSession, findProjectScope: scopeOf, isRestricted, store } = deps();
  return {
    getSession,
    findProjectScope: scopeOf,
    isRestricted,
    threads: store,
    commands: createDrizzleUiCommandStore(getDb()),
  };
}
