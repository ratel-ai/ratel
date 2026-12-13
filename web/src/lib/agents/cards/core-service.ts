import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { agentMessages, agentThreads } from "@/lib/agents/schema";
import { slackSyncedCardStore } from "@/lib/agents/slack/synced-store";
import { threadTitle } from "@/lib/agents/threads/store";
import type { MessagePart } from "@/lib/agents/threads/types";
import {
  cardFindingSchema,
  NOTIFY_TOOL_ID,
  PROPOSE_TOOL_ID,
  proposalAction,
} from "@/lib/agents/tools/cards";
import type {
  AgentCardInput,
  AgentCardSummary,
  AgentCardsPort,
  PostAgentCardResult,
} from "@/lib/contracts/agent-cards";
import type { Registry } from "@/lib/mcp/registry";
import { getDb } from "@/lib/platform/db/client";
import { projects } from "@/lib/platform/projects/schema";
import type { CardStore } from "./store";
import type { Card, CardAction } from "./types";

/**
 * The core's `AgentCardsPort` (`contracts/agent-cards.ts`): cards that an edition posts for a
 * project, as the Project Agent's own. The card's fields and its call are checked as the agent's
 * card tools check them (`tools/cards.ts`). Then a new thread of the agent gets one agent message
 * with the card, and the card is recorded in it with no cap and no minimum severity. A card that
 * is not new (a dedupe key of an open card) keeps its thread, so the new thread is removed.
 */

export type AgentCardsDeps = {
  db: Db;
  store: CardStore;
  /** The Project Agent's registry of the project: the operations a proposal may call. */
  registryFor(projectId: string): Promise<Registry>;
};

type Db = ReturnType<typeof getDb>;

/** A posted card is always made: no cap and no minimum severity holds it back. */
const ALWAYS = { dailyCap: Number.MAX_SAFE_INTEGER, minSeverity: "info" as const };

const fieldsSchema = cardFindingSchema.pick({
  title: true,
  summary: true,
  why: true,
  severity: true,
  evidence: true,
  visual: true,
  dedupeKey: true,
});

/** The service; without `deps`, it reaches the database at its first call, not at boot. */
export function createAgentCardsService(deps?: AgentCardsDeps): AgentCardsPort {
  let resolved = deps;
  const use = () => {
    resolved ??= defaultDeps();
    return resolved;
  };
  return {
    post: (input) => post(use(), input),

    async list(projectId, { limit }) {
      const cards = await use().store.listCards(projectId, { limit, viewer: null });
      return cards.map(toSummary);
    },

    async expire(projectId, cardId) {
      const result = await use().store.expire(projectId, cardId);
      if (result.ok) return { ok: true, card: toSummary(result.card) };
      if (result.reason === "not_found") {
        return { ok: false, error: "not_found", message: "No card has this id in the project." };
      }
      return { ok: false, error: "not_open", message: "Only an open card can be closed." };
    },
  };
}

async function post(deps: AgentCardsDeps, input: AgentCardInput): Promise<PostAgentCardResult> {
  const fields = fieldsSchema.safeParse(input);
  if (!fields.success) {
    return {
      ok: false,
      error: "invalid",
      message: "The card is not valid. No card was made.",
      issues: fields.error.issues.map(
        (issue) => `${issue.path.join(".") || "(card)"}: ${issue.message}`,
      ),
    };
  }
  const [project] = await deps.db
    .select({ organizationId: projects.organizationId })
    .from(projects)
    .where(eq(projects.id, input.projectId));
  if (!project) {
    return { ok: false, error: "not_found", message: "No project has this id." };
  }
  const action = await callOf(deps, input);
  if (!action.ok) return action;

  const threadId = await openThread(deps.db, {
    projectId: input.projectId,
    organizationId: project.organizationId,
    title: fields.data.title,
    parts: agentParts(input.kind, fields.data, action.action),
  });
  try {
    const result = await deps.store.recordFinding(
      {
        ...fields.data,
        projectId: input.projectId,
        organizationId: project.organizationId,
        threadId,
        runJobId: null,
        kind: input.kind,
        ...(action.action ? { action: action.action } : {}),
      },
      { ...ALWAYS, dayStart: new Date(0) },
    );
    if (result.outcome === "refused")
      throw new Error(`a posted card was refused: ${result.reason}`);
    if (result.outcome !== "created") await removeThread(deps.db, threadId);
    if (result.outcome === "unchanged") {
      return { ok: false, error: "applying", message: `${result.message} No card was made.` };
    }
    return { ok: true, outcome: result.outcome, card: toSummary(result.card) };
  } catch (error) {
    await removeThread(deps.db, threadId);
    throw error;
  }
}

function defaultDeps(): AgentCardsDeps {
  const db = getDb();
  return {
    db,
    // Each new card reaches the project's Slack channel, as the agent's cards do.
    store: slackSyncedCardStore(db),
    async registryFor(projectId) {
      const [{ projectAgentAuth }, { buildAgentToolset }] = await Promise.all([
        import("@/lib/agents/runtime/job"),
        import("@/lib/agents/tools/toolset"),
      ]);
      const { registry } = await buildAgentToolset({ auth: await projectAgentAuth(projectId) });
      return registry;
    },
  };
}

export function toSummary(card: Card): AgentCardSummary {
  return {
    id: card.id,
    projectId: card.projectId,
    kind: card.kind,
    status: card.status,
    outcome: card.outcome,
    severity: card.severity,
    title: card.title,
    summary: card.summary,
    why: card.why,
    evidence: card.evidence.map((item) =>
      item.value ? { label: item.label, value: item.value } : { label: item.label },
    ),
    visual: card.visual,
    action: card.action,
    dedupeKey: card.dedupeKey,
    createdAt: card.createdAt,
    updatedAt: card.updatedAt,
    resolvedAt: card.resolvedAt,
  };
}

/** A proposal's checked call; a notification has none. */
async function callOf(
  deps: AgentCardsDeps,
  input: AgentCardInput,
): Promise<{ ok: true; action: CardAction | null } | Extract<PostAgentCardResult, { ok: false }>> {
  if (input.kind === "notification") {
    return input.action
      ? { ok: false, error: "invalid", message: "A notification has no action. No card was made." }
      : { ok: true, action: null };
  }
  if (!input.action) {
    return {
      ok: false,
      error: "invalid",
      message: "A proposal needs an action: the call that runs when a member accepts it.",
    };
  }
  const registry = await deps.registryFor(input.projectId);
  const action = proposalAction(registry, input.action.operationId, input.action.params ?? {});
  if ("isError" in action) {
    return {
      ok: false,
      error: action.error as "unknown_operation" | "not_an_action" | "invalid_params",
      message: action.message,
      ...(action.issues ? { issues: action.issues } : {}),
    };
  }
  return { ok: true, action };
}

/** The new thread of the Project Agent, opened by no member, with the agent's one message. */
async function openThread(
  db: Db,
  thread: { projectId: string; organizationId: string; title: string; parts: MessagePart[] },
): Promise<string> {
  const now = new Date();
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(agentThreads)
      .values({
        projectId: thread.projectId,
        organizationId: thread.organizationId,
        title: threadTitle(thread.title),
        createdBy: null,
        createdAt: now,
        lastMessageAt: now,
      })
      .returning({ id: agentThreads.id });
    const threadId = (row as { id: string }).id;
    await tx.insert(agentMessages).values({
      threadId,
      projectId: thread.projectId,
      author: "agent",
      parts: thread.parts,
      createdAt: now,
    });
    return threadId;
  });
}

/** What the agent says in the thread: the card's summary, and its card tool's call. */
function agentParts(
  kind: AgentCardInput["kind"],
  fields: { title: string; summary: string; severity: string },
  action: CardAction | null,
): MessagePart[] {
  return [
    { type: "text", text: fields.summary },
    {
      type: "tool",
      toolCallId: `call_${randomUUID().replaceAll("-", "")}`,
      name: kind === "proposal" ? PROPOSE_TOOL_ID : NOTIFY_TOOL_ID,
      args: {
        title: fields.title,
        severity: fields.severity,
        ...(action ? { operationId: action.operationId } : {}),
      },
      risk: "propose",
      status: "ok",
      summary: `Made card: ${fields.title}`,
    },
  ];
}

async function removeThread(db: Db, threadId: string): Promise<void> {
  await db.delete(agentThreads).where(eq(agentThreads.id, threadId));
}
