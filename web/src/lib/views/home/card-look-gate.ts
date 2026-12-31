import type { CardLook } from "@/lib/contracts/card-look";
import type { CoreFlag, FlagSubject } from "@/lib/contracts/feature-flags";
import { type FeatureFlagDeps, featureEnabled } from "@/lib/platform/experimental-features";

/**
 * The look of the cards for whoever asks: `deck` with the `cardDeck` switch, else `plain`. The
 * server reads it one time for each request, and gives it to the components through
 * `CardLookProvider` (`components/console/agent/CardLook.tsx`); no component reads the switch.
 * Owner: rstagi. Remove this file and the flag once it is on for every organization.
 */
export const CARD_DECK_FLAG = "cardDeck" as const satisfies CoreFlag;

/** `cardLook` for a member of a project; `plain` for a person with no scope of it. */
export async function memberCardLook(
  projectId: string,
  scope: { organization: { id: string }; user: { externalId: string } } | null,
): Promise<CardLook> {
  if (!scope) return "plain";
  const { organization, user } = scope;
  return cardLook({ organizationId: organization.id, projectId, actor: user.externalId });
}

export async function cardLook(
  subject: FlagSubject,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<CardLook> {
  return (await featureEnabled(CARD_DECK_FLAG, subject, deps)) ? "deck" : "plain";
}
