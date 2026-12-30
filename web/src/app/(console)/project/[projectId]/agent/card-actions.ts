"use server";

import {
  actOnAgentCard,
  type CardActionInput,
  changeAgentCardSettings,
  listAgentCards,
  readAgentCard,
} from "@/lib/agents/cards/actions";
import { type CardDto, cardDtos, oneCardDto } from "@/lib/agents/cards/dto";
import type { UserCardSettings } from "@/lib/agents/cards/store";
import { cardActionDeps } from "@/lib/agents/cards/wiring";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import type { CardLook } from "@/lib/contracts/card-look";
import { getLogger } from "@/lib/platform/logger";
import { getSessionContext } from "@/lib/platform/session";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import { cardLook } from "@/lib/views/home/card-look-gate";

/** The cards of "Needs you" from the console: the surface `ui` in the audit. */

const logger = getLogger("agents/card-actions");

function deps() {
  return cardActionDeps(
    {
      getSession: getSessionContext,
      findProjectScope: (projectId) => findProjectScope(projectId),
      isRestricted: isRestrictedBySupportSession,
    },
    "ui",
    // The approver's current role in the project's organization.
    async ({ projectId }) => {
      const scope = await findProjectScope(projectId);
      return scope ? { kind: "member", role: scope.role } : null;
    },
  );
}

export type CardActionResult = { ok: true; card: CardDto } | { ok: false; error: string };

/** The member's cards in the order of spec 8.6, their card settings and the look of the cards. */
export async function listAgentCardsAction(input: {
  projectId: string;
}): Promise<
  | { ok: true; cards: CardDto[]; settings: UserCardSettings; look: CardLook }
  | { ok: false; error: string }
> {
  const listed = await listAgentCards(input, deps());
  if (!listed.ok) return listed;
  const [cards, scope] = await Promise.all([
    cardDtos(input.projectId, listed.cards),
    findProjectScope(input.projectId),
  ]);
  return {
    ok: true,
    cards,
    settings: listed.settings,
    look: scope
      ? await cardLook({
          organizationId: scope.organization.id,
          projectId: input.projectId,
          actor: scope.user.externalId,
        })
      : "plain",
  };
}

/** One card, with the member's own state. */
export async function readAgentCardAction(input: {
  projectId: string;
  cardId: string;
}): Promise<CardActionResult> {
  const read = await readAgentCard(input, deps());
  return read.ok ? { ok: true, card: await oneCardDto(input.projectId, read.card) } : read;
}

/** Accept, reject with feedback, ack, skip or defer one card. */
export async function actOnAgentCardAction(
  input: { projectId: string; cardId: string } & CardActionInput,
): Promise<CardActionResult> {
  try {
    const acted = await actOnAgentCard(input, deps());
    return acted.ok ? { ok: true, card: await oneCardDto(input.projectId, acted.card) } : acted;
  } catch (error) {
    logger.error(
      { err: error, project_id: input.projectId, card_id: input.cardId },
      "agent_card_action_failed",
    );
    return { ok: false, error: "Could not do that. Try again." };
  }
}

/** Show or hide the cards that other members resolved. */
export async function changeAgentCardSettingsAction(input: {
  projectId: string;
  showResolvedByOthers: boolean;
}): Promise<{ ok: true; settings: UserCardSettings } | { ok: false; error: string }> {
  return changeAgentCardSettings(input, deps());
}
