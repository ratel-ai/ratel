import { z } from "zod";
import { type AgentMessage, messageText, type ThreadSummary } from "@/lib/agents/threads/types";
import {
  listUserAgentThreads,
  readUserAgentThread,
  sendUserAgentMessage,
  type UserAgentActionDeps,
  type UserAgentCaller,
} from "@/lib/agents/user-agent/actions";
import { userAgentActionDeps } from "@/lib/agents/user-agent/wiring";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { forbidden } from "@/lib/mcp/errors";
import { agentRefusal } from "@/lib/mcp/operations/project-agent";
import { defineOperation, type McpOperation } from "@/lib/mcp/registry";

/**
 * The caller's own agent over MCP (spec 3.2, 9.4, D13): send it a message, list its threads, read
 * one. It is a person's: only a signed-in user (the `oauth` caller) has one; a project key and a
 * project's agent are refused. Its threads are its user's only, across their organizations.
 */

const threadIdParam = z
  .string()
  .uuid()
  .describe("The thread id, as list_user_agent_threads returns it.");

export function userAgentOperations(
  deps: () => UserAgentActionDeps = userAgentActionDeps,
): McpOperation[] {
  return [
    defineOperation({
      id: "send_user_agent_message",
      domain: "writes",
      title: "Message your agent",
      description:
        "Send a message to your own agent, in a new thread or in an existing one. Your agent works across every organization and project you can access, with your own access: it reads with your tools and asks each project's agent for work in that project. It answers in the background: then call get_user_agent_thread to read the answer.",
      keywords: ["my agent", "user agent", "personal agent", "ask across projects", "routine"],
      scope: "none",
      mutates: true,
      contentAccess: "checked",
      params: z.object({
        text: z.string().min(1).max(8_000).describe("The message."),
        threadId: threadIdParam.optional().describe("Omit to open a new thread."),
      }),
      async execute(ctx, params) {
        const sent = await sendUserAgentMessage(
          { text: params.text, ...(params.threadId ? { threadId: params.threadId } : {}) },
          callerOf(ctx.auth),
          deps(),
        );
        if (!sent.ok) throw agentRefusal(sent.error);
        return {
          data: { threadId: sent.threadId, messageId: sent.messageId, started: sent.started },
          hint: "Your agent works on it in the background. Call get_user_agent_thread with this threadId in a few seconds; while it is open, read it again. An answer from a project's agent comes later, in the same thread.",
        };
      },
    }),
    defineOperation({
      id: "list_user_agent_threads",
      domain: "observability",
      title: "List your agent's threads",
      description:
        "Your own agent's threads, open (it works on them) and closed, the newest message first. The results of your routines arrive here as threads, so read the new ones at the start of a session. Call get_user_agent_thread for one thread's messages.",
      keywords: ["my agent threads", "routine results", "user agent"],
      scope: "none",
      mutates: false,
      contentAccess: "checked",
      params: z.object({ status: z.enum(["open", "closed", "all"]).default("all") }),
      async execute(ctx, params) {
        const listed = await listUserAgentThreads(
          { status: params.status },
          callerOf(ctx.auth),
          deps(),
        );
        if (!listed.ok) throw agentRefusal(listed.error);
        return {
          data: { count: listed.threads.length, threads: listed.threads.map(threadRow) },
          ...(listed.threads.length === 0
            ? { hint: "No thread yet. send_user_agent_message opens one." }
            : {}),
        };
      },
    }),
    defineOperation({
      id: "get_user_agent_thread",
      domain: "observability",
      title: "Read your agent's thread",
      description:
        "One thread of your own agent: its state, and its messages oldest first, each with its author, its text, its tool calls in compact form, and its requests to and answers from project agents.",
      keywords: ["my agent answer", "user agent thread"],
      scope: "none",
      mutates: false,
      contentAccess: "checked",
      params: z.object({ threadId: threadIdParam }),
      async execute(ctx, params) {
        const read = await readUserAgentThread(
          { threadId: params.threadId },
          callerOf(ctx.auth),
          deps(),
        );
        if (!read.ok) throw agentRefusal(read.error);
        return {
          data: { thread: threadRow(read.thread), messages: read.messages.map(messageRow) },
          ...(read.thread.open
            ? { hint: "Your agent still works. Read again in a few seconds." }
            : {}),
        };
      },
    }),
  ];
}

/** The caller as their agent's user; only a signed-in person has one. */
function callerOf(auth: McpAuthContext): UserAgentCaller {
  if (auth.kind !== "oauth") {
    throw forbidden(
      "Your own agent needs your sign-in: connect your MCP client with your account, not a project key.",
    );
  }
  // The agents key a person on the external id, as their threads, cards and Slack links do.
  return {
    userId: auth.externalUserId,
    externalUserId: auth.externalUserId,
    name: "A member",
    memberships: auth.memberships,
  };
}

function threadRow(thread: ThreadSummary) {
  return {
    id: thread.id,
    title: thread.title,
    status: thread.status,
    open: thread.open,
    ...(thread.lastError ? { lastError: thread.lastError } : {}),
    lastMessageAt: thread.lastMessageAt.toISOString(),
    createdAt: thread.createdAt.toISOString(),
  };
}

function messageRow(message: AgentMessage) {
  const request = message.parts.find((part) => part.type === "request");
  return {
    id: message.id,
    author: message.author,
    ...(message.authorName ? { authorName: message.authorName } : {}),
    createdAt: message.createdAt.toISOString(),
    text: messageText(message),
    ...(request
      ? {
          request: {
            id: request.requestId,
            direction: request.direction,
            intent: request.intent,
            status: request.status,
          },
        }
      : {}),
    tools: message.parts.flatMap((part) =>
      part.type === "tool"
        ? [
            {
              name: part.name,
              status: part.status,
              ...(part.summary ? { summary: part.summary } : {}),
            },
          ]
        : [],
    ),
  };
}
