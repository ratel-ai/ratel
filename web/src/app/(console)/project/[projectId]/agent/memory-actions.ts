"use server";

import { agentsEnabled } from "@/lib/agents/gate";
import {
  changeAgentMemory,
  deleteAgentMemory,
  listAgentMemory,
  saveAgentMemory,
} from "@/lib/agents/memory/actions";
import { type MemoryItemDto, memoryItemDto } from "@/lib/agents/memory/dto";
import { memoryActionDeps } from "@/lib/agents/memory/wiring";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { getLogger } from "@/lib/platform/logger";
import { getSessionContext } from "@/lib/platform/session";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";

/** The Agent tab's Memory section: the surface `ui` in the audit. */

const logger = getLogger("agents/memory-actions");

export type MemoryActionResult = { ok: true; item: MemoryItemDto } | { ok: false; error: string };

function deps() {
  return memoryActionDeps(
    {
      getSession: getSessionContext,
      findProjectScope: (id) => findProjectScope(id),
      enabled: (subject) => agentsEnabled(subject),
      isRestricted: isRestrictedBySupportSession,
    },
    "ui",
  );
}

/** The project's memory and the member's own. */
export async function listAgentMemoryAction(input: {
  projectId: string;
  query?: string;
}): Promise<{ ok: true; items: MemoryItemDto[] } | { ok: false; error: string }> {
  const listed = await listAgentMemory(input, deps());
  return listed.ok ? { ok: true, items: listed.items.map(memoryItemDto) } : listed;
}

/** A new item: the project's, or the member's own. */
export async function saveAgentMemoryAction(input: {
  projectId: string;
  scope: "project" | "user";
  content: string;
}): Promise<MemoryActionResult> {
  return guarded(input.projectId, "save", async () => {
    const saved = await saveAgentMemory(input, deps());
    return saved.ok ? { ok: true, item: memoryItemDto(saved.item) } : saved;
  });
}

/** Change an item's content. */
export async function changeAgentMemoryAction(input: {
  projectId: string;
  itemId: string;
  content?: string;
  expiresAt?: string | null;
}): Promise<MemoryActionResult> {
  return guarded(input.projectId, "change", async () => {
    const changed = await changeAgentMemory(input, deps());
    return changed.ok ? { ok: true, item: memoryItemDto(changed.item) } : changed;
  });
}

/** Delete an item. */
export async function deleteAgentMemoryAction(input: {
  projectId: string;
  itemId: string;
}): Promise<MemoryActionResult> {
  return guarded(input.projectId, "delete", async () => {
    const deleted = await deleteAgentMemory(input, deps());
    return deleted.ok ? { ok: true, item: memoryItemDto(deleted.item) } : deleted;
  });
}

async function guarded<T>(
  projectId: string,
  action: string,
  run: () => Promise<T | { ok: false; error: string }>,
): Promise<T | { ok: false; error: string }> {
  try {
    return await run();
  } catch (error) {
    logger.error({ err: error, project_id: projectId, action }, "agent_memory_action_failed");
    return { ok: false, error: "Could not do that. Try again." };
  }
}
