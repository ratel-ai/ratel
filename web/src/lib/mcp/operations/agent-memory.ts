import { z } from "zod";
import {
  changeAgentMemory,
  deleteAgentMemory,
  listAgentMemory,
  type MemoryActionDeps,
  saveAgentMemory,
} from "@/lib/agents/memory/actions";
import { memoryItemDto, memorySummary } from "@/lib/agents/memory/dto";
import {
  memoryFieldsSchema,
  memoryPatchSchema,
  memoryScopeSchema,
} from "@/lib/agents/memory/types";
import { memoryActionDeps } from "@/lib/agents/memory/wiring";
import { agentHref } from "@/lib/agents/paths";
import type { AgentAccessDeps } from "@/lib/agents/threads/actions";
import { projectScoped } from "@/lib/mcp/operations/params";
import {
  agentRefusal,
  defaultProjectAgentDeps,
  mcpAgentAccess,
} from "@/lib/mcp/operations/project-agent";
import { defineOperation, type McpOperation, type OperationContext } from "@/lib/mcp/registry";

/**
 * The agents' memory over MCP (spec 7, 9.5): list it, save an item, change one, delete one. Each
 * calls the same action as the Agent tab's Memory section, with the surface `mcp` in the audit.
 * A coding agent sees the project's items and the items of the person whose credential it uses.
 * Listed with the `agents` flag on for the caller.
 */

export interface AgentMemoryOperationDeps {
  enabled: AgentAccessDeps["enabled"];
  memoryDeps(access: AgentAccessDeps): MemoryActionDeps;
}

export const defaultAgentMemoryDeps: AgentMemoryOperationDeps = {
  enabled: defaultProjectAgentDeps.enabled,
  memoryDeps: (access) => memoryActionDeps(access, "mcp"),
};

const itemIdParam = z
  .string()
  .uuid()
  .describe("The memory item id, as list_agent_memory returns it.");

export function agentMemoryOperations(
  deps: AgentMemoryOperationDeps = defaultAgentMemoryDeps,
): McpOperation[] {
  const actionDeps = (ctx: OperationContext) => deps.memoryDeps(mcpAgentAccess(ctx, deps.enabled));
  return [
    defineOperation({
      id: "list_agent_memory",
      domain: "observability",
      title: "List the agent's memory",
      description:
        "What the project agent remembers: the project's facts and the team's feedback on past cards, and your own items. Each item has its scope (project or user), kind (fact or feedback), source (thread, card or user) with the thread or card id, confidence, author and end. With query, only the items relevant to it.",
      keywords: ["agent memory", "what the agent remembers", "feedback", "preferences"],
      scope: "project",
      mutates: false,
      params: z.object({
        ...projectScoped,
        query: z.string().trim().max(500).optional().describe("Only the items relevant to this."),
        scope: memoryScopeSchema.optional().describe("Only the project's items, or only yours."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(10)
          .describe("At most this many, with query."),
      }),
      async execute(ctx, params) {
        const listed = await listAgentMemory(
          { ...params, projectId: ctx.projectId },
          actionDeps(ctx),
        );
        if (!listed.ok) throw agentRefusal(listed.error);
        return {
          data: {
            summary: memorySummary(listed.items),
            count: listed.items.length,
            items: listed.items.map(memoryItemDto),
            href: memoryHref(ctx.projectId),
          },
          ...(listed.items.length === 0
            ? { hint: "Nothing yet. save_agent_memory adds an item." }
            : {}),
        };
      },
    }),
    defineOperation({
      id: "save_agent_memory",
      domain: "writes",
      title: "Save an agent memory item",
      description:
        "Tell the project agent a durable fact or preference that its runs follow: scope project for the whole team (audited), or user for yours only.",
      keywords: ["remember", "teach the agent", "agent preference"],
      scope: "project",
      mutates: true,
      params: z.object({ ...projectScoped, ...memoryFieldsSchema.shape }),
      async execute(ctx, params) {
        const saved = await saveAgentMemory(
          { ...params, projectId: ctx.projectId },
          actionDeps(ctx),
        );
        if (!saved.ok) throw agentRefusal(saved.error);
        return { data: memoryItemDto(saved.item) };
      },
    }),
    defineOperation({
      id: "change_agent_memory",
      domain: "writes",
      title: "Change an agent memory item",
      description:
        "Change a memory item's content, or when it stops counting (expiresAt; null keeps it). A project item's change is audited; a user item is only yours.",
      keywords: ["edit memory", "correct the agent"],
      scope: "project",
      mutates: true,
      params: z.object({ ...projectScoped, itemId: itemIdParam, ...memoryPatchSchema.shape }),
      async execute(ctx, params) {
        const changed = await changeAgentMemory(
          { ...params, projectId: ctx.projectId },
          actionDeps(ctx),
        );
        if (!changed.ok) throw agentRefusal(changed.error);
        return { data: memoryItemDto(changed.item) };
      },
    }),
    defineOperation({
      id: "delete_agent_memory",
      domain: "writes",
      title: "Delete an agent memory item",
      description:
        "Make the project agent forget one item. A project item's deletion is audited with the item.",
      keywords: ["forget", "remove memory"],
      scope: "project",
      mutates: true,
      params: z.object({ ...projectScoped, itemId: itemIdParam }),
      async execute(ctx, params) {
        const deleted = await deleteAgentMemory(
          { projectId: ctx.projectId, itemId: params.itemId },
          actionDeps(ctx),
        );
        if (!deleted.ok) throw agentRefusal(deleted.error);
        return { data: { deleted: true, item: memoryItemDto(deleted.item) } };
      },
    }),
  ];
}

function memoryHref(projectId: string): string {
  return `${agentHref(projectId)}/memory`;
}
