import { parseProjectUuid } from "@/lib/console/scope/cookie";
import type { ThreadStore } from "./store";
import { ThreadNotFoundError } from "./store";
import type { AgentMessage, AgentThread, ThreadSummary } from "./types";

/**
 * What a member does with the project's agent, on the console and on MCP (ADR-0014): send a
 * message, list the threads, read one. The console's server actions and the MCP operations call
 * these, with the session or the MCP caller as the access check.
 */

export const MAX_MESSAGE_LENGTH = 8_000;
const THREAD_LIMIT = 50;

/** Who may act on which project: every agent action passes through it. */
export interface AgentAccessDeps {
  getSession(): Promise<{
    user: { id: string; externalId: string; name?: string | null; email?: string | null };
  } | null>;
  findProjectScope(
    projectId: string,
    userId: string,
  ): Promise<{ project: { id: string }; organization: { id: string } } | null>;
  /** The `agents` flag for this project and person. */
  enabled(subject: { projectId: string; organizationId: string; actor: string }): Promise<boolean>;
  /** An admin support session may look but not write. */
  isRestricted(): Promise<boolean>;
}

export interface AgentSubject {
  projectId: string;
  organizationId: string;
  actor: string;
  /** How the thread shows the author. */
  name: string;
}

export interface AgentActionDeps extends AgentAccessDeps {
  store: Pick<ThreadStore, "postMessage" | "getThread" | "listThreads" | "listMessages">;
  /** Start the run now where this process runs jobs; the worker takes it otherwise. */
  scheduleRun(projectId: string): void;
}

export type ThreadFilter = "open" | "closed" | "all";

export type SendResult =
  | { ok: true; threadId: string; messageId: string; started: boolean }
  | { ok: false; error: string };

export type ListResult = { ok: true; threads: ThreadSummary[] } | { ok: false; error: string };

export type ReadResult =
  | { ok: true; thread: ThreadSummary & { traceId: string | null }; messages: AgentMessage[] }
  | { ok: false; error: string };

const INVALID = { ok: false, error: "The agent request is invalid." } as const;
const MISSING = { ok: false, error: "This thread does not exist." } as const;

/** Send a message to the project's agent: a new thread without `threadId`. */
export async function sendAgentMessage(raw: unknown, deps: AgentActionDeps): Promise<SendResult> {
  const input = record(raw);
  const access = await authorizeAgent(input.projectId, deps, { write: true });
  if (!access.ok) return access;
  const text = typeof input.text === "string" ? input.text.trim() : "";
  if (!text) return { ok: false, error: "Write a message first." };
  if (text.length > MAX_MESSAGE_LENGTH) {
    return { ok: false, error: `A message can have ${MAX_MESSAGE_LENGTH} characters.` };
  }
  const threadId = input.threadId === undefined ? undefined : uuidOf(input.threadId);
  if (threadId === null) return INVALID;
  const { subject } = access;
  try {
    const posted = await deps.store.postMessage({
      projectId: subject.projectId,
      organizationId: subject.organizationId,
      ...(threadId ? { threadId } : {}),
      authorId: subject.actor,
      authorName: subject.name,
      text,
    });
    if (posted.runJobId) deps.scheduleRun(subject.projectId);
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

/** The project's threads, open and closed; the newest message first. */
export async function listAgentThreads(raw: unknown, deps: AgentActionDeps): Promise<ListResult> {
  const input = record(raw);
  const access = await authorizeAgent(input.projectId, deps);
  if (!access.ok) return access;
  const filter: ThreadFilter =
    input.status === "open" || input.status === "closed" ? input.status : "all";
  const threads = (await deps.store.listThreads(access.subject.projectId, THREAD_LIMIT))
    .map(summary)
    .filter((thread) => filter === "all" || thread.open === (filter === "open"));
  return { ok: true, threads };
}

/** One thread with its messages, oldest first. */
export async function readAgentThread(raw: unknown, deps: AgentActionDeps): Promise<ReadResult> {
  const input = record(raw);
  const access = await authorizeAgent(input.projectId, deps);
  if (!access.ok) return access;
  const threadId = uuidOf(input.threadId);
  if (!threadId) return INVALID;
  const thread = await deps.store.getThread(threadId);
  if (!thread || thread.projectId !== access.subject.projectId) return MISSING;
  const messages = await deps.store.listMessages(threadId);
  return { ok: true, thread: { ...summary(thread), traceId: thread.traceId }, messages };
}

/** Require a session, project membership, the `agents` flag, and no support session to write. */
export async function authorizeAgent(
  rawProjectId: unknown,
  deps: AgentAccessDeps,
  options: { write?: boolean } = {},
): Promise<{ ok: true; subject: AgentSubject } | { ok: false; error: string }> {
  const projectId = uuidOf(rawProjectId);
  if (!projectId) return INVALID;
  const session = await deps.getSession();
  if (!session) return { ok: false, error: "Sign in to talk to the agent." };
  const scope = await deps.findProjectScope(projectId, session.user.id);
  if (!scope) return { ok: false, error: "You cannot use this project's agent." };
  const subject = {
    projectId: scope.project.id,
    organizationId: scope.organization.id,
    actor: session.user.externalId,
    name: session.user.name || session.user.email || session.user.externalId,
  };
  if (!(await deps.enabled(subject))) return { ok: false, error: "The agent is not on." };
  if (options.write && (await deps.isRestricted())) {
    return { ok: false, error: "A support session cannot write to the agent." };
  }
  return { ok: true, subject };
}

function summary(thread: AgentThread): ThreadSummary {
  return {
    id: thread.id,
    title: thread.title,
    status: thread.status,
    lastError: thread.lastError,
    createdBy: thread.createdBy,
    createdAt: thread.createdAt,
    lastMessageAt: thread.lastMessageAt,
    open: thread.status === "running",
  };
}

function record(raw: unknown): Record<string, unknown> {
  return typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
}

function uuidOf(raw: unknown): string | null {
  return typeof raw === "string" ? parseProjectUuid(raw) : null;
}
