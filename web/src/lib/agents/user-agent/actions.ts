import { MAX_MESSAGE_LENGTH } from "@/lib/agents/threads/actions";
import { ThreadNotFoundError, type ThreadStore } from "@/lib/agents/threads/store";
import { type AgentMessage, type ThreadSummary, threadSummary } from "@/lib/agents/threads/types";
import type { UserAgentMembership } from "./identity";

/**
 * What a user does with their own agent (spec 3.2, 9.4): send it a message, list its threads,
 * read one. No console page exists for it (D13): MCP calls these, and Slack's DMs. A User Agent
 * thread is its user's only. A new one goes into the user's home project, the first project of
 * the organizations with the agents on: only its run job queues there.
 */

export type UserAgentCaller = {
  /** The person's external id: the agents key people on it. */
  userId: string;
  externalUserId: string;
  /** How the thread shows the user. */
  name: string;
  memberships: readonly UserAgentMembership[];
  /**
   * The one organization this caller's agent reaches: a Slack DM's workspace. Its new threads keep
   * it, and it continues only threads that keep it. Absent (MCP): every organization above.
   */
  reachOrganizationId?: string;
};

export interface UserAgentActionDeps {
  store: Pick<ThreadStore, "postMessage" | "getThread" | "listUserThreads" | "listMessages">;
  /** The caller's memberships with the `agents` flag on. */
  enabledMemberships(caller: UserAgentCaller): Promise<UserAgentMembership[]>;
  /** The oldest project of these organizations, or null when they have none. */
  homeProject(
    organizationIds: readonly string[],
  ): Promise<{ projectId: string; organizationId: string } | null>;
  /** Start the run now where this process runs jobs; the worker takes it otherwise. */
  scheduleRun(projectId: string): void;
}

export type UserAgentSendResult =
  | { ok: true; threadId: string; messageId: string; started: boolean }
  | { ok: false; error: string };

export type UserAgentListResult =
  | { ok: true; threads: ThreadSummary[] }
  | { ok: false; error: string };

export type UserAgentReadResult =
  | { ok: true; thread: ThreadSummary; messages: AgentMessage[] }
  | { ok: false; error: string };

const THREAD_LIMIT = 50;
const OFF = { ok: false, error: "Your agent is not on in any of your organizations." } as const;
const MISSING = { ok: false, error: "This thread does not exist." } as const;

/** Send a message to the caller's own agent: a new thread without `threadId`. */
export async function sendUserAgentMessage(
  input: { text: string; threadId?: string },
  caller: UserAgentCaller,
  deps: UserAgentActionDeps,
): Promise<UserAgentSendResult> {
  const text = input.text.trim();
  if (!text) return { ok: false, error: "Write a message first." };
  if (text.length > MAX_MESSAGE_LENGTH) {
    return { ok: false, error: `A message can have ${MAX_MESSAGE_LENGTH} characters.` };
  }
  const memberships = await deps.enabledMemberships(caller);
  if (memberships.length === 0) return OFF;

  let place: { projectId: string; organizationId: string } | null;
  if (input.threadId) {
    const thread = await deps.store.getThread(input.threadId);
    if (!thread || thread.agent !== "user" || thread.userId !== caller.userId) return MISSING;
    // A thread that reaches more than the caller does is not continued here.
    if (caller.reachOrganizationId && thread.reachOrganizationId !== caller.reachOrganizationId) {
      return MISSING;
    }
    place = { projectId: thread.projectId, organizationId: thread.organizationId };
  } else {
    place = await deps.homeProject(memberships.map((membership) => membership.organizationId));
    if (!place) return { ok: false, error: "Your organizations have no project yet." };
  }
  try {
    const posted = await deps.store.postMessage({
      ...place,
      ...(input.threadId ? { threadId: input.threadId } : {}),
      owner: {
        agent: "user",
        userId: caller.userId,
        ...(caller.reachOrganizationId ? { reachOrganizationId: caller.reachOrganizationId } : {}),
      },
      authorId: caller.userId,
      authorName: caller.name,
      text,
    });
    if (posted.runJobId) deps.scheduleRun(place.projectId);
    return {
      ok: true,
      threadId: posted.threadId,
      messageId: posted.messageId,
      started: posted.runJobId !== null,
    };
  } catch (error) {
    if (error instanceof ThreadNotFoundError) return MISSING;
    throw error;
  }
}

/** The caller's agent threads, open and closed; the newest message first. */
export async function listUserAgentThreads(
  input: { status: "open" | "closed" | "all" },
  caller: UserAgentCaller,
  deps: UserAgentActionDeps,
): Promise<UserAgentListResult> {
  if ((await deps.enabledMemberships(caller)).length === 0) return OFF;
  const threads = (await deps.store.listUserThreads(caller.userId, THREAD_LIMIT))
    .map(threadSummary)
    .filter((thread) => input.status === "all" || thread.open === (input.status === "open"));
  return { ok: true, threads };
}

/** One of the caller's agent threads with its messages, oldest first. */
export async function readUserAgentThread(
  input: { threadId: string },
  caller: UserAgentCaller,
  deps: UserAgentActionDeps,
): Promise<UserAgentReadResult> {
  if ((await deps.enabledMemberships(caller)).length === 0) return OFF;
  const thread = await deps.store.getThread(input.threadId);
  if (!thread || thread.agent !== "user" || thread.userId !== caller.userId) return MISSING;
  return {
    ok: true,
    thread: threadSummary(thread),
    messages: await deps.store.listMessages(thread.id),
  };
}
