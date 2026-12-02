import { parsePageContext } from "@/lib/agents/page/context";
import { parseProjectUuid } from "@/lib/console/scope/cookie";
import { type AgentApproval, type ApprovalStore, approvalLapsed } from "./approvals";
import type { ThreadStore } from "./store";
import { ThreadNotFoundError } from "./store";
import { type AgentMessage, type AgentThread, type ThreadSummary, threadSummary } from "./types";

/**
 * What a member does with the project's agent, on the console and on MCP (ADR-0016): send a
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
  /** The inline approvals of interactive threads, read with their thread. */
  approvals: Pick<ApprovalStore, "listForThread">;
  /** Start the run now where this process runs jobs; the worker takes it otherwise. */
  scheduleRun(projectId: string): void;
}

export type ThreadFilter = "open" | "closed" | "all";

export type SendResult =
  | { ok: true; threadId: string; messageId: string; started: boolean }
  | { ok: false; error: string };

export type ListResult = { ok: true; threads: ThreadSummary[] } | { ok: false; error: string };

export type ReadResult =
  | {
      ok: true;
      thread: ThreadSummary & { traceId: string | null };
      messages: AgentMessage[];
      approvals: AgentApproval[];
    }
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
  if (threadId && !(await visibleThread(deps, threadId, subject))) return MISSING;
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

/**
 * Ask the project's agent in the background (plan decision private-cards): a new thread that only
 * the member sees, whose run ends with one card for them. The caller shows the work and may open
 * the thread.
 */
export async function askAgentInBackground(
  raw: unknown,
  deps: AgentActionDeps,
): Promise<SendResult> {
  const input = record(raw);
  const access = await authorizeAgent(input.projectId, deps, { write: true });
  if (!access.ok) return access;
  const text = typeof input.text === "string" ? input.text.trim() : "";
  if (!text) return { ok: false, error: "Write a message first." };
  if (text.length > MAX_MESSAGE_LENGTH) {
    return { ok: false, error: `A message can have ${MAX_MESSAGE_LENGTH} characters.` };
  }
  const { subject } = access;
  const posted = await deps.store.postMessage({
    projectId: subject.projectId,
    organizationId: subject.organizationId,
    authorId: subject.actor,
    authorName: subject.name,
    text,
    privateTo: subject.actor,
    answerAsCard: true,
  });
  if (posted.runJobId) deps.scheduleRun(subject.projectId);
  return {
    ok: true,
    threadId: posted.threadId,
    messageId: posted.messageId,
    started: posted.runJobId !== null,
  };
}

/**
 * Work with the project's agent on a page (plan decision floating-agent-interactive): a message in
 * an interactive thread that only the member sees, a new one without `threadId`. The run answers
 * in the thread and makes no card; a change it wants waits for the member's approval there. The
 * message carries the page in view (`page`, `page/context.ts`), kept with it for the run and the
 * thread's readers.
 */
export async function askAgentInteractively(
  raw: unknown,
  deps: AgentActionDeps,
): Promise<SendResult> {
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
  if (threadId) {
    const thread = await visibleThread(deps, threadId, subject);
    if (!thread) return MISSING;
    if (thread.mode !== "interactive") {
      return { ok: false, error: "This thread is not an interactive one." };
    }
  }
  // The page in view as the member sent it; a context that is not of this project is dropped.
  const page = input.page === undefined ? null : parsePageContext(input.page, subject.projectId);
  const posted = await deps.store.postMessage({
    projectId: subject.projectId,
    organizationId: subject.organizationId,
    authorId: subject.actor,
    authorName: subject.name,
    text,
    ...(page ? { parts: [{ type: "page" as const, context: page }] } : {}),
    ...(threadId ? { threadId } : { privateTo: subject.actor, mode: "interactive" as const }),
  });
  if (posted.runJobId) deps.scheduleRun(subject.projectId);
  return {
    ok: true,
    threadId: posted.threadId,
    messageId: posted.messageId,
    started: posted.runJobId !== null,
  };
}

/** The project's threads that the member sees, open and closed; the newest message first. */
export async function listAgentThreads(raw: unknown, deps: AgentActionDeps): Promise<ListResult> {
  const input = record(raw);
  const access = await authorizeAgent(input.projectId, deps);
  if (!access.ok) return access;
  const filter: ThreadFilter =
    input.status === "open" || input.status === "closed" ? input.status : "all";
  const { subject } = access;
  const threads = (await deps.store.listThreads(subject.projectId, THREAD_LIMIT, subject.actor))
    .map(threadSummary)
    .filter((thread) => filter === "all" || thread.open === (filter === "open"));
  return { ok: true, threads };
}

/**
 * One thread with its messages, oldest first. A pending approval whose run no longer waits for it
 * reads as expired: nobody can decide it any more.
 */
export async function readAgentThread(raw: unknown, deps: AgentActionDeps): Promise<ReadResult> {
  const input = record(raw);
  const access = await authorizeAgent(input.projectId, deps);
  if (!access.ok) return access;
  const threadId = uuidOf(input.threadId);
  if (!threadId) return INVALID;
  const thread = await visibleThread(deps, threadId, access.subject);
  if (!thread) return MISSING;
  const now = new Date();
  const [messages, approvals] = await Promise.all([
    deps.store.listMessages(threadId),
    deps.approvals.listForThread(threadId),
  ]);
  return {
    ok: true,
    thread: { ...threadSummary(thread), traceId: thread.traceId },
    messages,
    approvals: approvals.map((approval) =>
      approval.status === "pending" && approvalLapsed(approval, thread, now)
        ? { ...approval, status: "expired" as const }
        : approval,
    ),
  };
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

/**
 * The thread, when it is the project agent's and the member sees it; a private one is its
 * member's. A User Agent's thread is never reached here: its user reaches it through their own
 * agent's actions (`user-agent/actions.ts`), with their own identity.
 */
export async function visibleThread(
  deps: { store: Pick<ThreadStore, "getThread"> },
  threadId: string,
  subject: AgentSubject,
): Promise<AgentThread | null> {
  const thread = await deps.store.getThread(threadId);
  if (!thread || thread.projectId !== subject.projectId || thread.agent !== "project") return null;
  if (thread.privateTo !== null && thread.privateTo !== subject.actor) return null;
  return thread;
}

function record(raw: unknown): Record<string, unknown> {
  return typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
}

function uuidOf(raw: unknown): string | null {
  return typeof raw === "string" ? parseProjectUuid(raw) : null;
}
