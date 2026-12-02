import { z } from "zod";
import { agentsEnabled } from "@/lib/agents/gate";
import { agentHref } from "@/lib/agents/paths";
import {
  type AgentAccessDeps,
  type AgentActionDeps,
  askAgentInBackground,
  askAgentInteractively,
  listAgentThreads,
  readAgentThread,
  sendAgentMessage,
} from "@/lib/agents/threads/actions";
import { createDrizzleApprovalStore } from "@/lib/agents/threads/approvals";
import { approvalDto } from "@/lib/agents/threads/dto";
import { createDrizzleThreadStore } from "@/lib/agents/threads/store";
import {
  type AgentMessage,
  messagePage,
  messageText,
  type ThreadSummary,
} from "@/lib/agents/threads/types";
import { readAgentUsage } from "@/lib/agents/usage/actions";
import { type AgentUsageRow, agentUsageByAgent } from "@/lib/agents/usage/store";
import type { AgentBudgetAnswer, AgentBudgetRequest } from "@/lib/contracts/entitlements";
import { scheduleProjectDrain } from "@/lib/jobs/route-helpers";
import { isProjectBound, type McpAuthContext } from "@/lib/mcp/auth";
import { forbidden, invalidParams, McpOperationError } from "@/lib/mcp/errors";
import { mcpActor } from "@/lib/mcp/operations/health";
import { mcpSessionDeps } from "@/lib/mcp/operations/loop/tasks";
import { callerRole } from "@/lib/mcp/operations/monitoring/deps";
import { projectScoped } from "@/lib/mcp/operations/params";
import { defineOperation, type McpOperation, type OperationContext } from "@/lib/mcp/registry";
import { getDb } from "@/lib/platform/db/client";
import { checkAgentBudget } from "@/lib/platform/entitlements";

/**
 * The project's agent over MCP (ADR-0016): send it a message (in the background, or in
 * interactive mode), list its threads, read one. Each
 * calls the same action as the Agent tab, behind the same `agents` flag and access check. Listed
 * only with the flag on for the caller (`agentsForCaller`); off, they do not exist.
 */

export interface ProjectAgentOperationDeps {
  store(): AgentActionDeps["store"];
  approvals(): AgentActionDeps["approvals"];
  enabled: AgentActionDeps["enabled"];
  scheduleRun(projectId: string): void;
  usageByAgent(organizationId: string, since: Date): Promise<AgentUsageRow[]>;
  checkBudget(request: AgentBudgetRequest): Promise<AgentBudgetAnswer>;
  now(): Date;
}

export const defaultProjectAgentDeps: ProjectAgentOperationDeps = {
  store: () => createDrizzleThreadStore(getDb()),
  approvals: () => createDrizzleApprovalStore(getDb()),
  enabled: ({ projectId, organizationId, actor }) =>
    agentsEnabled({ projectId, organizationId, actor }),
  scheduleRun: (projectId) => scheduleProjectDrain(projectId),
  usageByAgent: (organizationId, since) => agentUsageByAgent(getDb(), organizationId, since),
  checkBudget: checkAgentBudget,
  now: () => new Date(),
};

const threadIdParam = z
  .string()
  .uuid()
  .describe("The thread id, as list_agent_threads returns it.");

export function projectAgentOperations(
  deps: ProjectAgentOperationDeps = defaultProjectAgentDeps,
): McpOperation[] {
  return [
    defineOperation({
      id: "send_agent_message",
      domain: "writes",
      title: "Message the project agent",
      description:
        "Send a message to the project's agent, in a new thread or in an existing one. The agent answers in the background with the project's read tools. Then call get_agent_thread to read the answer. A message sent while it works steers or follows the answer in progress.",
      keywords: ["project agent", "ask the agent", "chat", "agent thread"],
      scope: "project",
      mutates: true,
      params: z.object({
        ...projectScoped,
        text: z.string().min(1).max(8_000).describe("The message."),
        threadId: threadIdParam.optional().describe("Omit to open a new thread."),
      }),
      async execute(ctx, params) {
        const actions = actionDeps(ctx, deps);
        const sent = await sendAgentMessage(
          { projectId: ctx.projectId, threadId: params.threadId, text: params.text },
          actions,
        );
        if (!sent.ok) throw agentRefusal(sent.error);
        return {
          data: {
            threadId: sent.threadId,
            messageId: sent.messageId,
            started: sent.started,
            href: agentHref(ctx.projectId, sent.threadId),
          },
          hint: "The agent works on it in the background. Call get_agent_thread with this threadId in a few seconds; while it is open, read it again.",
        };
      },
    }),
    defineOperation({
      id: "ask_agent_in_background",
      domain: "writes",
      title: "Ask the project agent in the background",
      description:
        "Ask the project's agent a question in the background. It opens a thread that only you see, and the run ends with one card for you only: a notification with the answer, or a proposal when the answer is a change. Then call list_agent_cards or get_agent_thread with the threadId to read the result.",
      keywords: ["ask the agent", "background", "private card", "project agent"],
      scope: "project",
      mutates: true,
      params: z.object({
        ...projectScoped,
        text: z.string().min(1).max(8_000).describe("The question."),
      }),
      async execute(ctx, params) {
        const asked = await askAgentInBackground(
          { projectId: ctx.projectId, text: params.text },
          actionDeps(ctx, deps),
        );
        if (!asked.ok) throw agentRefusal(asked.error);
        return {
          data: {
            threadId: asked.threadId,
            messageId: asked.messageId,
            started: asked.started,
            href: agentHref(ctx.projectId, asked.threadId),
          },
          hint: "The agent works on it in the background and ends with one card for you. Call list_agent_cards in a few seconds, or get_agent_thread with this threadId to follow the work.",
        };
      },
    }),
    defineOperation({
      id: "ask_agent_interactively",
      domain: "writes",
      title: "Work with the project agent directly",
      description:
        "Send a message to the project's agent in interactive mode: it answers in a thread that only you see and makes no card. A change it wants waits for your approval in the thread: read the approvals with get_agent_thread, then call approve_agent_action or deny_agent_action. Pass threadId to go on in the same interactive thread. The agent sees no console page here: describe what you look at in the message.",
      keywords: ["work with the agent", "interactive mode", "direct answer"],
      scope: "project",
      mutates: true,
      params: z.object({
        ...projectScoped,
        text: z.string().min(1).max(8_000).describe("The message."),
        threadId: threadIdParam
          .optional()
          .describe("An interactive thread to go on in; omit to open a new one."),
      }),
      async execute(ctx, params) {
        const asked = await askAgentInteractively(
          { projectId: ctx.projectId, threadId: params.threadId, text: params.text },
          actionDeps(ctx, deps),
        );
        if (!asked.ok) throw agentRefusal(asked.error);
        return {
          data: {
            threadId: asked.threadId,
            messageId: asked.messageId,
            started: asked.started,
            href: agentHref(ctx.projectId, asked.threadId),
          },
          hint: "The agent works on it now. Call get_agent_thread with this threadId in a few seconds; approve or deny a pending approval there.",
        };
      },
    }),
    defineOperation({
      id: "list_agent_threads",
      domain: "observability",
      title: "List the project agent's threads",
      description:
        "The project agent's threads, open (it works on them) and closed, the newest message first: title, state, last message time. Call get_agent_thread for one thread's messages.",
      keywords: ["agent threads", "conversations"],
      scope: "project",
      mutates: false,
      params: z.object({
        ...projectScoped,
        status: z.enum(["open", "closed", "all"]).default("all"),
      }),
      async execute(ctx, params) {
        const listed = await listAgentThreads(
          { projectId: ctx.projectId, status: params.status },
          actionDeps(ctx, deps),
        );
        if (!listed.ok) throw agentRefusal(listed.error);
        return {
          data: {
            count: listed.threads.length,
            threads: listed.threads.map((thread) => threadRow(ctx.projectId, thread)),
            href: agentHref(ctx.projectId),
          },
          ...(listed.threads.length === 0
            ? { hint: "No thread yet. send_agent_message opens one." }
            : {}),
        };
      },
    }),
    defineOperation({
      id: "get_agent_usage",
      domain: "account",
      title: "Agent usage and limits",
      description:
        "The agents' model use in the last 7 or 30 days, per agent: calls, input and output tokens, cost in USD, with totals (an organization admin sees the organization's agents; a project key sees its project's agents only). Also the limit state for the caller: allowed, allowed with a warning near a cap, or refused with the cap (organization or user) and its reset time.",
      keywords: ["agent cost", "agent tokens", "agent budget", "agent limit"],
      scope: "project",
      mutates: false,
      params: z.object({
        ...projectScoped,
        windowDays: z.union([z.literal(7), z.literal(30)]).default(7),
      }),
      async execute(ctx, params) {
        const read = await readAgentUsage(
          { projectId: ctx.projectId, windowDays: params.windowDays },
          {
            ...actionDeps(ctx, deps),
            // A project key or the project's agent reads its own project only (spec 11).
            usageView: async () =>
              ctx.auth.kind !== "oauth"
                ? "project"
                : callerRole(ctx) === "admin"
                  ? "organization"
                  : "none",
            usageByAgent: deps.usageByAgent,
            checkBudget: deps.checkBudget,
            now: deps.now,
          },
        );
        if (!read.ok) throw agentRefusal(read.error);
        return {
          data: {
            windowDays: read.windowDays,
            limit: read.limit,
            usage: read.usage
              ? {
                  agents: read.usage.agents.map((row) => ({
                    ...row,
                    costUsd: round4(row.costUsd),
                  })),
                  totals: { ...read.usage.totals, costUsd: round4(read.usage.totals.costUsd) },
                }
              : null,
            href: `${agentHref(ctx.projectId)}/usage`,
          },
          ...(read.usage === null
            ? { hint: "Tokens and cost per agent are for organization admins." }
            : {}),
        };
      },
    }),
    defineOperation({
      id: "get_agent_thread",
      domain: "observability",
      title: "Read a project agent thread",
      description:
        "One thread of the project's agent: its state, and its messages oldest first, each with its author, its text and its tool calls in compact form.",
      keywords: ["agent answer", "agent thread messages"],
      scope: "project",
      mutates: false,
      params: z.object({ ...projectScoped, threadId: threadIdParam }),
      async execute(ctx, params) {
        const read = await readAgentThread(
          { projectId: ctx.projectId, threadId: params.threadId },
          actionDeps(ctx, deps),
        );
        if (!read.ok) throw agentRefusal(read.error);
        return {
          data: {
            ...threadView(ctx.projectId, read.thread, read.messages),
            ...(read.approvals.length > 0 ? { approvals: read.approvals.map(approvalDto) } : {}),
          },
          ...(read.thread.open
            ? { hint: "The agent still works. Read again in a few seconds." }
            : {}),
        };
      },
    }),
  ];
}

/** Whether the agent tools are listed for a caller. A failed decision hides them. */
export async function agentsForCaller(auth: McpAuthContext): Promise<boolean> {
  try {
    if (auth.kind === "project-agent") return false;
    if (isProjectBound(auth)) {
      return await agentsEnabled({
        projectId: auth.projectId,
        ...(auth.organization ? { organizationId: auth.organization.id } : {}),
        actor: `project:${auth.projectId}`,
      });
    }
    const checks = await Promise.all(
      auth.memberships.map(({ organizationId }) =>
        agentsEnabled({ organizationId, actor: auth.externalUserId }),
      ),
    );
    return checks.some(Boolean);
  } catch {
    return false;
  }
}

/** The actions' access check, answered for the MCP caller. */
function actionDeps(ctx: OperationContext, deps: ProjectAgentOperationDeps): AgentActionDeps {
  return {
    ...mcpAgentAccess(ctx, deps.enabled),
    store: deps.store(),
    approvals: deps.approvals(),
    scheduleRun: deps.scheduleRun,
  };
}

/** The agent actions' access check for an MCP caller: its identity, membership and the flag. */
export function mcpAgentAccess(
  ctx: OperationContext,
  enabled: AgentAccessDeps["enabled"],
): AgentAccessDeps {
  const actor = mcpActor(ctx.auth, ctx.projectId);
  const session = mcpSessionDeps(ctx, actor);
  return {
    ...session,
    getSession: async () => ({
      user: { id: actor, externalId: actor, name: authorName(ctx.auth) },
    }),
    enabled,
    isRestricted: async () => false,
  };
}

function authorName(auth: McpAuthContext): string {
  if (auth.kind === "oauth") return "A member, through MCP";
  if (auth.kind === "project-agent") return "The project agent";
  return "A project API key";
}

function threadRow(projectId: string, thread: ThreadSummary) {
  return {
    id: thread.id,
    title: thread.title,
    status: thread.status,
    open: thread.open,
    ...(thread.private ? { private: true } : {}),
    ...(thread.mode === "interactive" ? { mode: thread.mode } : {}),
    ...(thread.lastError ? { lastError: thread.lastError } : {}),
    lastMessageAt: thread.lastMessageAt.toISOString(),
    createdAt: thread.createdAt.toISOString(),
    href: agentHref(projectId, thread.id),
  };
}

function threadView(
  projectId: string,
  thread: ThreadSummary & { traceId: string | null },
  messages: readonly AgentMessage[],
) {
  return {
    thread: {
      ...threadRow(projectId, thread),
      ...(thread.traceId ? { traceId: thread.traceId } : {}),
    },
    messages: messages.map((message) => ({
      id: message.id,
      author: message.author,
      ...(message.authorName ? { authorName: message.authorName } : {}),
      createdAt: message.createdAt.toISOString(),
      text: messageText(message),
      ...(messagePage(message) ? { page: messagePage(message) } : {}),
      tools: message.parts.flatMap((part) =>
        part.type === "tool"
          ? [
              {
                name: part.name,
                status: part.status,
                ...(part.risk ? { risk: part.risk } : {}),
                ...(part.summary ? { summary: part.summary } : {}),
              },
            ]
          : [],
      ),
    })),
  };
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

/** An action's refusal as the tool's error. */
export function agentRefusal(message: string): McpOperationError {
  if (/does not exist/.test(message)) return new McpOperationError("not_found", message);
  if (/^(You cannot|Sign in|The agent is not on|A support session)/.test(message)) {
    return forbidden(message);
  }
  return invalidParams(message);
}
