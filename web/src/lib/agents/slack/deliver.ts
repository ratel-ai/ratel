import type { CardStore } from "@/lib/agents/cards/store";
import type { Card } from "@/lib/agents/cards/types";
import { postToChannel, type SlackWorkspaceDeps, updateMessage } from "@/lib/views/slack/channels";
import { cardMessage } from "./message";
import type { SlackCardStore } from "./store";

/**
 * Each new card goes to its project's channel at once, as one message, and that message follows
 * the card wherever it changes (spec 9.3): the console, Slack, MCP or a run. Slack never decides
 * a card: a failed post or update is logged and the card stands. A private card is never posted.
 */

export interface SyncDeps {
  store: SlackCardStore;
  workspace: SlackWorkspaceDeps;
  /** This deployment's origin, for Open in Ratel. */
  origin: string;
  log(fields: Record<string, unknown>, event: string): void;
}

export type SyncOutcome = "posted" | "updated" | "skipped" | "failed";

/** Post a card that has no message yet, or update its message in place. Never throws. */
export async function syncCardToSlack(card: Card, deps: SyncDeps): Promise<SyncOutcome> {
  try {
    return await sync(card, deps);
  } catch (error) {
    deps.log(
      { project_id: card.projectId, card_id: card.id, error: errorName(error) },
      "agent_card_slack_failed",
    );
    return "failed";
  }
}

/**
 * The card store, with each change of a card followed by its Slack message: a new or updated
 * finding, the cards it supersedes, a resolution, an expire and the end of an accepted card's
 * operation.
 */
export function withSlackSync(store: CardStore, sync: (card: Card) => Promise<unknown>): CardStore {
  return {
    ...store,
    async recordFinding(input, limits) {
      const result = await store.recordFinding(input, limits);
      if (result.outcome === "created" || result.outcome === "updated") {
        await sync(result.card);
        for (const id of input.supersedes ?? []) {
          const replaced = await store.getCard(input.projectId, id);
          if (replaced) await sync(replaced);
        }
      }
      return result;
    },
    async resolve(projectId, cardId, event) {
      const result = await store.resolve(projectId, cardId, event);
      if (result.ok) await sync(result.card);
      return result;
    },
    async expire(projectId, cardId) {
      const result = await store.expire(projectId, cardId);
      if (result.ok) await sync(result.card);
      return result;
    },
    async finishApply(cardId, outcome) {
      const card = await store.finishApply(cardId, outcome);
      await sync(card);
      return card;
    },
  };
}

async function sync(card: Card, deps: SyncDeps): Promise<SyncOutcome> {
  // A private card is its member's alone: the project's channel never sees it.
  if (card.privateTo !== null) return "skipped";
  const message = cardMessage(card, deps.origin);
  const ref = await deps.store.message(card.id);
  if (ref) {
    // A post under way sends the card as it was; the next change updates it.
    if (!ref.ts) return "skipped";
    const target = { organizationId: card.organizationId, ...ref, ts: ref.ts };
    const updated = await updateMessage(target, message, deps.workspace);
    if (updated.ok) return "updated";
    deps.log(
      { project_id: card.projectId, card_id: card.id, code: updated.code },
      "agent_card_slack_update_failed",
    );
    return "failed";
  }
  // Only a live card is news: one resolved before it reached Slack stays in the console.
  if (card.status !== "open") return "skipped";
  const channel = await deps.store.channel(card.projectId);
  if (!channel) return "skipped";
  const connection = await deps.workspace.connection(card.organizationId);
  if (!connection || connection.lost) return "skipped";
  const target = {
    organizationId: card.organizationId,
    teamId: connection.teamId,
    channelId: channel.channelId,
  };
  if (!(await deps.store.claimPost({ cardId: card.id, projectId: card.projectId, ...target })))
    return "skipped";
  const posted = await postToChannel(target, message, deps.workspace).catch(() => null);
  await deps.store.finishPost(card.id, posted?.ok ? posted.ts : null);
  if (posted?.ok && posted.ts) return "posted";
  deps.log(
    {
      project_id: card.projectId,
      card_id: card.id,
      code: posted && !posted.ok ? posted.code : "no_ts",
    },
    "agent_card_slack_post_failed",
  );
  return "failed";
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}
