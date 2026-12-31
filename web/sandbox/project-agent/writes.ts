import { randomUUID } from "node:crypto";
import type { ToolSet } from "ai";
import { getConfig } from "@/config";
import { decideFinding } from "@/lib/agents/cards/domain";
import type { CardStore } from "@/lib/agents/cards/store";
import type { Card } from "@/lib/agents/cards/types";
import { createDrizzleMemoryStore } from "@/lib/agents/memory/store";
import type { AgentThread } from "@/lib/agents/threads/types";
import {
  cardLimits,
  NOTIFY_TOOL_ID,
  PROPOSE_TOOL_ID,
  withCardTools,
} from "@/lib/agents/tools/cards";
import { REMEMBER_TOOL_ID } from "@/lib/agents/tools/memory";
import { NOTIFY_USER_TOOL_ID } from "@/lib/agents/tools/requests";
import { CREATE_ROUTINE_TOOL_ID } from "@/lib/agents/tools/routines";
import type { AgentToolset } from "@/lib/agents/tools/toolset";
import { getDb } from "@/lib/platform/db/client";

/**
 * The tools of the agent that write, simulated: each accepted call is recorded for the checks of the
 * case, and nothing goes to the database. The two card tools keep the checks of the app (the
 * operation, its params, the severity, a finding that the team rejected), because the agent reads
 * their refusals and tries again.
 */

export const WRITE_TOOLS = [
  PROPOSE_TOOL_ID,
  NOTIFY_TOOL_ID,
  REMEMBER_TOOL_ID,
  CREATE_ROUTINE_TOOL_ID,
  NOTIFY_USER_TOOL_ID,
] as const;
export type WriteTool = (typeof WRITE_TOOLS)[number];

/** One accepted call of a tool that writes. A refused call made nothing, so it is not here. */
export type Write = { tool: WriteTool; input: Record<string, unknown> };

/** The texts in the input of a write, each on its own line. */
export function textOf(value: unknown): string {
  if (typeof value === "object" && value !== null)
    return Object.values(value).map(textOf).join("\n");
  return String(value ?? "");
}

/**
 * The toolset with its write tools simulated; each accepted call goes in `writes`. A tool that the
 * run does not have stays absent.
 */
export function simulateWrites(
  toolset: AgentToolset,
  thread: AgentThread,
  writes: Write[],
  { requireVisual = false }: { requireVisual?: boolean } = {},
): AgentToolset {
  const cardWrites = new Map<string, Write>();
  const cards = withCardTools(toolset, {
    thread,
    store: memoryCardStore(),
    limits: cardLimits(getConfig().agents, { asked: false }),
    requireVisual,
    memory: createDrizzleMemoryStore(getDb()),
  }).tools;
  const answers: Record<WriteTool, (input: Record<string, unknown>, options: never) => unknown> = {
    [PROPOSE_TOOL_ID]: (input, options) => cards[PROPOSE_TOOL_ID]?.execute?.(input, options),
    [NOTIFY_TOOL_ID]: (input, options) => cards[NOTIFY_TOOL_ID]?.execute?.(input, options),
    [REMEMBER_TOOL_ID]: ({ scope, content }) => ({
      memoryId: randomUUID(),
      scope,
      summary: `Remembered: ${content}`,
    }),
    [CREATE_ROUTINE_TOOL_ID]: ({ name }) => ({
      routineId: randomUUID(),
      summary: `Created routine: ${name}`,
      nextRunAt: null,
    }),
    [NOTIFY_USER_TOOL_ID]: () => ({ requestId: randomUUID(), status: "pending" }),
  };
  const tools: ToolSet = { ...toolset.tools };
  for (const name of WRITE_TOOLS) {
    const real = tools[name];
    if (!real) continue;
    tools[name] = {
      ...real,
      execute: async (input: Record<string, unknown>, options: never) => {
        const answer = await answers[name](input, options);
        if (isRefusal(answer)) return answer;
        // A second call for the same finding updates its card, so it is not one more write.
        const cardId = cardIdOf(answer);
        const card = cardId === undefined ? undefined : cardWrites.get(cardId);
        if (card) return Object.assign(card, { tool: name, input }) && answer;
        const write: Write = { tool: name, input };
        writes.push(write);
        if (cardId !== undefined) cardWrites.set(cardId, write);
        return answer;
      },
    } as ToolSet[string];
  }
  return { ...toolset, tools };
}

function isRefusal(answer: unknown): boolean {
  return typeof answer === "object" && answer !== null && "isError" in answer;
}

function cardIdOf(answer: unknown): string | undefined {
  return (answer as { cardId?: string } | undefined)?.cardId;
}

/** The cards of one run, in memory, with the limits of the app (`decideFinding`). */
function memoryCardStore(): Pick<CardStore, "recordFinding"> {
  const cards: Pick<Card, "id" | "title" | "status" | "dedupeKey">[] = [];
  return {
    async recordFinding({ title, severity, dedupeKey }, limits) {
      const live = cards.find((card) => dedupeKey && card.dedupeKey === dedupeKey);
      const decision = decideFinding({
        severity,
        live: live && { id: live.id, status: live.status, sameCall: true },
        createdToday: cards.length,
        dailyCap: limits.dailyCap,
        minSeverity: limits.minSeverity,
      });
      if (decision.action === "refuse") {
        return { outcome: "refused", reason: decision.reason, message: decision.message };
      }
      if (live) return { outcome: "updated", card: Object.assign(live, { title }) as Card };
      const card = {
        id: randomUUID(),
        title,
        status: "open",
        dedupeKey: dedupeKey ?? null,
      } as Card;
      cards.push(card);
      return { outcome: "created", card };
    },
  };
}
