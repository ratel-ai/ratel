"use server";

import { agentsEnabled } from "@/lib/agents/gate";
import {
  type AgentActionDeps,
  askAgentInBackground,
  listAgentThreads,
  readAgentThread,
  sendAgentMessage,
  type ThreadFilter,
} from "@/lib/agents/threads/actions";
import { type MessageDto, messageDto, type ThreadDto, threadDto } from "@/lib/agents/threads/dto";
import { createDrizzleThreadStore } from "@/lib/agents/threads/store";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { scheduleProjectDrain } from "@/lib/jobs/route-helpers";
import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { getSessionContext } from "@/lib/platform/session";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";

const logger = getLogger("agents/actions");

function deps(): AgentActionDeps {
  return {
    getSession: getSessionContext,
    findProjectScope: (projectId) => findProjectScope(projectId),
    enabled: (subject) => agentsEnabled(subject),
    isRestricted: isRestrictedBySupportSession,
    store: createDrizzleThreadStore(getDb()),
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
    return asked.ok ? { ok: true, threadId: asked.threadId, started: asked.started } : asked;
  } catch (error) {
    logger.error({ err: error, project_id: input.projectId }, "agent_ask_failed");
    return { ok: false, error: "Could not ask the agent. Try again." };
  }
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
  | { ok: true; thread: ThreadDto & { traceId: string | null }; messages: MessageDto[] }
  | { ok: false; error: string }
> {
  const read = await readAgentThread(input, deps());
  if (!read.ok) return read;
  return {
    ok: true,
    thread: { ...threadDto(read.thread), traceId: read.thread.traceId },
    messages: read.messages.map(messageDto),
  };
}
