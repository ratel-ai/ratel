/**
 * Threads and messages as the agents' code sees them (ADR-0014), independent of the tables.
 */

export type ThreadStatus = "idle" | "running" | "failed" | "stopped";

/** `routine`: the first message of a routine's run, with its instructions. */
export type MessageAuthor = "human" | "agent" | "system" | "routine";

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
  | { type: "ack"; messageId: string; decision: "steer" | "queue" };

export type AgentThread = {
  id: string;
  projectId: string;
  organizationId: string;
  agent: string;
  title: string;
  status: ThreadStatus;
  runJobId: string | null;
  lastError: string | null;
  traceId: string | null;
  createdBy: string | null;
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
  "id" | "title" | "status" | "lastError" | "createdBy" | "createdAt" | "lastMessageAt"
> & { open: boolean };

/** One model call, as a usage record stores it. */
export type UsageRecord = {
  organizationId: string;
  projectId: string;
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
