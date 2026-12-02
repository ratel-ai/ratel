import { type ToolSet, tool } from "ai";
import { z } from "zod";
import {
  askProjectAgent,
  MAX_REQUEST_TEXT,
  notifyUser,
  type RequestDeps,
} from "@/lib/agents/requests/protocol";
import type { RequestSender } from "@/lib/agents/requests/types";
import type { AgentThread } from "@/lib/agents/threads/types";
import type { AgentToolset } from "./toolset";

/**
 * The agent-to-agent tools (spec 3.3, `requests/protocol.ts`). A User Agent gets
 * `ask_project_agent`; a Project Agent gets `notify_user`. Both are `read` class: neither changes
 * a project. The loop guards and the access check refuse with a structured error, and nothing is
 * sent.
 */

export const ASK_PROJECT_AGENT_TOOL_ID = "ask_project_agent";
export const NOTIFY_USER_TOOL_ID = "notify_user";

export type RequestToolsContext = {
  thread: AgentThread;
  /** The sending agent, resolved when a tool runs (the acting member is known then). */
  sender(): Promise<RequestSender>;
  deps: RequestDeps;
};

const text = z.string().trim().min(1).max(MAX_REQUEST_TEXT);

const askInput = z.object({
  projectId: z.string().uuid().describe("The project whose agent you ask."),
  question: text.describe("The question, complete: the project's agent sees nothing else."),
});

const notifyInput = z.object({
  userId: z.string().min(1).describe("The member to tell."),
  text: text.describe("The message for the member, complete and short."),
});

/** The toolset with the request tool of the sender's kind beside the others. */
export function withRequestTools(
  toolset: AgentToolset,
  context: RequestToolsContext,
  kind: RequestSender["agent"],
): AgentToolset {
  const id = kind === "user" ? ASK_PROJECT_AGENT_TOOL_ID : NOTIFY_USER_TOOL_ID;
  return {
    ...toolset,
    tools: { ...toolset.tools, ...buildRequestTools(context, kind) },
    riskOf: (operationId) => (operationId === id ? "read" : toolset.riskOf(operationId)),
  };
}

export function buildRequestTools(
  context: RequestToolsContext,
  kind: RequestSender["agent"],
): ToolSet {
  if (kind === "user") {
    return {
      [ASK_PROJECT_AGENT_TOOL_ID]: tool({
        description:
          "Ask the agent of one of your user's projects to look into something there. Its answer comes back to this thread as a new message; do not wait for it in this turn.",
        inputSchema: askInput,
        execute: async ({ projectId, question }) =>
          askProjectAgent(
            { sender: await context.sender(), origin: context.thread, projectId, question },
            context.deps,
          ),
      }),
    };
  }
  return {
    [NOTIFY_USER_TOOL_ID]: tool({
      description:
        "Tell one member of this project something, through their own agent, on their channels. It only delivers the message: it never acts for them.",
      inputSchema: notifyInput,
      execute: async ({ userId, text: message }) =>
        notifyUser(
          { sender: await context.sender(), origin: context.thread, userId, text: message },
          context.deps,
        ),
    }),
  };
}
