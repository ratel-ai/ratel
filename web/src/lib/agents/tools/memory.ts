import { type ToolSet, tool } from "ai";
import { z } from "zod";
import type { AuditStore } from "@/lib/agents/audit/store";
import { agentItemExpiry, SIGNAL_CONFIDENCE } from "@/lib/agents/memory/domain";
import { memoryItemDto } from "@/lib/agents/memory/dto";
import { recallMemory } from "@/lib/agents/memory/recall";
import type { MemoryStore } from "@/lib/agents/memory/store";
import { memoryContentSchema, PROJECT_AGENT_AUTHOR } from "@/lib/agents/memory/types";
import type { ThreadStore } from "@/lib/agents/threads/store";
import type { AgentThread } from "@/lib/agents/threads/types";
import type { AgentToolset } from "./toolset";

/**
 * The agent's memory tools (spec 7, D23): `remember` saves a durable fact, `recall_memory`
 * searches the memory. A project item is the team's and audited (consent `agent`, surface
 * `agent`); a `user` item is the member's own, so only a run that a member's message started can
 * save one, for that member. The agent's own items expire after 90 days. Both are `read` class:
 * they change only the agent's own notes, which members see and edit in the Agent tab.
 */

export const REMEMBER_TOOL_ID = "remember";
export const RECALL_TOOL_ID = "recall_memory";

export type MemoryToolsContext = {
  thread: AgentThread;
  threads: Pick<ThreadStore, "listMessages">;
  store: Pick<MemoryStore, "create" | "list">;
  audit: Pick<AuditStore, "record">;
  now(): Date;
};

export type RememberResult =
  | { memoryId: string; scope: "project" | "user"; summary: string }
  | { isError: true; error: "no_member"; message: string };

const rememberInput = z.object({
  content: memoryContentSchema,
  scope: z
    .enum(["project", "user"])
    .default("project")
    .describe(
      "project: true for the whole team. user: a preference of the member who wrote to you.",
    ),
});

const recallInput = z.object({
  query: z.string().trim().min(1).max(500).describe("What you need to remember about."),
  limit: z.number().int().min(1).max(20).default(8),
});

/** The toolset with the memory tools beside the others. */
export function withMemoryTools(toolset: AgentToolset, context: MemoryToolsContext): AgentToolset {
  return {
    ...toolset,
    tools: { ...toolset.tools, ...buildMemoryTools(context) },
    riskOf: (id) =>
      id === REMEMBER_TOOL_ID || id === RECALL_TOOL_ID ? "read" : toolset.riskOf(id),
  };
}

export function buildMemoryTools(context: MemoryToolsContext): ToolSet {
  return {
    [REMEMBER_TOOL_ID]: tool({
      description:
        "Save a durable fact or preference that later runs need: what a member told you about the project, a convention, a threshold the team chose. One or two sentences. Do not save what the tools can read again.",
      inputSchema: rememberInput,
      execute: async (input) => remember(context, input),
    }),
    [RECALL_TOOL_ID]: tool({
      description:
        "Search what the team taught you: facts, preferences, and the feedback on past cards. Cite an item you use as [memory:<id>].",
      inputSchema: recallInput,
      execute: async ({ query, limit }) => {
        const items = await recallMemory(context.store, {
          projectId: context.thread.projectId,
          userId: await memberOfRun(context),
          query,
          now: context.now(),
          limit,
        });
        return { count: items.length, items: items.map(memoryItemDto) };
      },
    }),
  };
}

async function remember(
  context: MemoryToolsContext,
  input: z.infer<typeof rememberInput>,
): Promise<RememberResult> {
  const { thread } = context;
  const member = await memberOfRun(context);
  if (input.scope === "user" && !member) {
    return {
      isError: true,
      error: "no_member",
      message:
        "No member wrote to you in this run, so there is nobody to keep a user item for. Save it for the project, or not at all.",
    };
  }
  const now = context.now();
  const item = await context.store.create(
    {
      projectId: thread.projectId,
      organizationId: thread.organizationId,
      scope: input.scope,
      userId: input.scope === "user" ? member : null,
      kind: "fact",
      content: input.content,
      source: "thread",
      sourceId: thread.id,
      findingKey: null,
      signal: null,
      confidence: SIGNAL_CONFIDENCE.agent,
      authorId: PROJECT_AGENT_AUTHOR.id,
      authorName: PROJECT_AGENT_AUTHOR.name,
      expiresAt: agentItemExpiry(now),
    },
    now,
  );
  if (item.scope === "project") {
    await context.audit.record({
      projectId: thread.projectId,
      organizationId: thread.organizationId,
      agent: "project",
      approverId: PROJECT_AGENT_AUTHOR.id,
      approverName: PROJECT_AGENT_AUTHOR.name,
      surface: "agent",
      consent: "agent",
      threadId: thread.id,
      operationId: "save_agent_memory",
      params: { scope: item.scope, content: item.content },
      before: null,
      after: item,
      outcome: "ok",
    });
  }
  return { memoryId: item.id, scope: item.scope, summary: `Remembered: ${item.content}` };
}

/** The member whose message this run took last, or null for a routine's run. */
async function memberOfRun(context: MemoryToolsContext): Promise<string | null> {
  const { thread } = context;
  const message = (await context.threads.listMessages(thread.id)).findLast(
    (candidate) =>
      candidate.author === "human" &&
      candidate.authorId !== null &&
      candidate.runJobId === thread.runJobId,
  );
  return message?.authorId ?? null;
}
