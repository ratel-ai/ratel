import type { PageContext } from "@/lib/agents/page/context";
import type { AgentBudgetCap } from "@/lib/contracts/entitlements";

/**
 * Threads and messages as the agents' code sees them (ADR-0016), independent of the tables.
 */

export type ThreadStatus = "idle" | "running" | "failed" | "stopped";

/**
 * `chat`: answers in the thread, a change goes through a proposal card. `interactive`: a member
 * works with the agent on a page; no card, and an `act` call waits for their approval inline.
 */
export type ThreadMode = "chat" | "interactive";

/**
 * `routine`: the first message of a routine's run, with its instructions. `request`: a message
 * from another agent (spec 3.3): a request it sends, or the answer to one this thread sent.
 */
export type MessageAuthor = "human" | "agent" | "system" | "routine" | "request";

/** A tool call in compact form: what ran, with which args (secrets redacted), and how it went. */
export type ToolCallPart = {
  type: "tool";
  toolCallId: string;
  /** The capability tool, or the operation an `invoke_tool` call named. */
  name: string;
  args: Record<string, unknown>;
  risk?: "read" | "propose" | "act";
  status: "ok" | "error" | "refused";
  /** A short line about the result; never the result's data. */
  summary?: string;
};

export type MessagePart =
  | { type: "text"; text: string }
  | ToolCallPart
  /** The agent saw a message that arrived while it worked, and what it does with it. */
  | { type: "ack"; messageId: string; decision: "steer" | "queue" }
  | RequestPart
  | ApprovalPart
  | LimitPart
  /** The page the member looked at when they sent an interactive message (`page/context.ts`). */
  | { type: "page"; context: PageContext };

/**
 * An `act` call of an interactive run that waits for the member's approval (`approvals.ts`). Its
 * state lives in the approval; readers join it by `approvalId`.
 */
export type ApprovalPart = {
  type: "approval";
  approvalId: string;
  operationId: string;
  /** The call's args, secrets redacted. */
  args: Record<string, unknown>;
};

/**
 * On the system message of a run that a budget stopped: the cap that is used (organization or user)
 * and when it resets. The browser reads it to tell an edition (`contracts/console-hooks.ts`).
 */
export type LimitPart = { type: "limit"; cap: AgentBudgetCap; resetsAt: string | null };

/**
 * An agent-to-agent request in a thread (`requests/`): `sent` in its origin thread, `received` in
 * the thread it opened, `answer` back in the origin thread. The text is in a text part beside it.
 */
export type RequestPart = {
  type: "request";
  requestId: string;
  direction: "sent" | "received" | "answer";
  intent: "ask" | "notify";
  status: "pending" | "answered" | "delivered" | "failed";
};

export type AgentThread = {
  id: string;
  projectId: string;
  organizationId: string;
  /** `project` or `user` (`schema.ts`). */
  agent: string;
  /** The User Agent's user, for a `user` thread. */
  userId: string | null;
  title: string;
  status: ThreadStatus;
  runJobId: string | null;
  lastError: string | null;
  traceId: string | null;
  createdBy: string | null;
  /** The one member who sees this Project Agent thread; null: the whole project. */
  privateTo: string | null;
  /** The one organization this User Agent thread reaches (a Slack DM's); null: all of its user's. */
  reachOrganizationId: string | null;
  mode: ThreadMode;
  createdAt: Date;
  lastMessageAt: Date;
};

export type AgentMessage = {
  id: string;
  threadId: string;
  author: MessageAuthor;
  authorId: string | null;
  authorName: string | null;
  parts: MessagePart[];
  runJobId: string | null;
  handledAt: Date | null;
  createdAt: Date;
};

/** A thread in a list: open while a run works on it. */
export type ThreadSummary = Pick<
  AgentThread,
  "id" | "title" | "status" | "lastError" | "createdBy" | "createdAt" | "lastMessageAt" | "mode"
> & {
  open: boolean;
  /** Only its member sees it (a background ask). */
  private: boolean;
};

/** One model call, as a usage record stores it. */
export type UsageRecord = {
  organizationId: string;
  /** The organization is a best guess: the run named none yet (a User Agent's run). */
  organizationGuess?: boolean;
  /** Null for a User Agent's call: it is no project's. */
  projectId: string | null;
  userId: string | null;
  agent: string;
  threadId: string;
  runJobId: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  costUsd: number;
};

/** The text of a message's text parts. */
export function messageText(message: Pick<AgentMessage, "parts">): string {
  return message.parts
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n")
    .trim();
}

/** A thread as a list shows it: open while a run works on it. */
export function threadSummary(thread: AgentThread): ThreadSummary {
  return {
    id: thread.id,
    title: thread.title,
    status: thread.status,
    lastError: thread.lastError,
    createdBy: thread.createdBy,
    mode: thread.mode,
    private: thread.privateTo !== null,
    createdAt: thread.createdAt,
    lastMessageAt: thread.lastMessageAt,
    open: thread.status === "running",
  };
}

/** The page context a message carries, if any. */
export function messagePage(message: Pick<AgentMessage, "parts">): PageContext | null {
  for (const part of message.parts) if (part.type === "page") return part.context;
  return null;
}
