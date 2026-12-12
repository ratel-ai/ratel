import type { CardStore } from "@/lib/agents/cards/store";
import {
  type AgentActionDeps,
  authorizeAgent,
  MAX_MESSAGE_LENGTH,
  type SendResult,
} from "@/lib/agents/threads/actions";
import { parseProjectUuid } from "@/lib/console/scope/cookie";

/**
 * Ask the agent from the Overview (`overviewSetup`): an ask in the HUD, or an edit of one card. Each
 * is a background ask (a private thread whose run ends with cards for the member) that knows the
 * cards the member has in view; a reply's run replaces its card (`overview/prompt.ts`). The
 * console's server action and the MCP operation call it; `enabled` is the `overviewSetup` gate.
 */

/** The most cards in view a run is told about. */
export const MAX_CARDS_IN_VIEW = 20;

export interface OverviewActionDeps extends AgentActionDeps {
  /** The `overviewSetup` switch for the member. */
  enabled(subject: { projectId: string; organizationId: string; actor: string }): Promise<boolean>;
  cards: Pick<CardStore, "getCard">;
}

export async function askOverview(raw: unknown, deps: OverviewActionDeps): Promise<SendResult> {
  const input = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const access = await authorizeAgent(input.projectId, deps, { write: true });
  if (!access.ok) return access;
  if (!(await deps.enabled(access.subject))) return { ok: false, error: "The agent is not on." };
  const text = typeof input.text === "string" ? input.text.trim() : "";
  if (!text) return { ok: false, error: "Write a message first." };
  if (text.length > MAX_MESSAGE_LENGTH) {
    return { ok: false, error: `A message can have ${MAX_MESSAGE_LENGTH} characters.` };
  }
  const { subject } = access;
  const seen = async (id: string) => {
    const card = await deps.cards.getCard(subject.projectId, id);
    return card && (card.privateTo === null || card.privateTo === subject.actor) ? card : null;
  };

  const replace = input.replace === undefined ? undefined : uuidOf(input.replace);
  if (replace === null) return { ok: false, error: "The agent request is invalid." };
  if (replace) {
    const card = await seen(replace);
    if (!card) return { ok: false, error: "This card does not exist." };
    if (card.status !== "open") {
      return { ok: false, error: "This card is no longer open: it cannot change." };
    }
  }
  const asked = Array.isArray(input.cardIds) ? input.cardIds : [];
  const ids = [...new Set([...(replace ? [replace] : []), ...asked])]
    .map(uuidOf)
    .filter((id): id is string => id !== null)
    .slice(0, MAX_CARDS_IN_VIEW);
  const cards = (await Promise.all(ids.map(async (id) => ((await seen(id)) ? id : null)))).filter(
    (id): id is string => id !== null,
  );

  const posted = await deps.store.postMessage({
    projectId: subject.projectId,
    organizationId: subject.organizationId,
    authorId: subject.actor,
    authorName: subject.name,
    text,
    privateTo: subject.actor,
    answerAsCard: true,
    overview: { cards, ...(replace ? { replace } : {}) },
  });
  if (posted.runJobId) deps.scheduleRun(subject.projectId);
  return {
    ok: true,
    threadId: posted.threadId,
    messageId: posted.messageId,
    started: posted.runJobId !== null,
  };
}

function uuidOf(raw: unknown): string | null {
  return typeof raw === "string" ? parseProjectUuid(raw) : null;
}
