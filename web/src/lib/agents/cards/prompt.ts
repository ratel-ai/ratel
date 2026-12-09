/**
 * The one line a person copies from a card into Claude Code, and the short id it names the card
 * by. Slack (`slack/message.ts`) and the console (`AgentCard.tsx`) show the same line; the Ratel
 * MCP operations `get_agent_card` and `resolve_agent_card` read the short id. Pure, so a client
 * component can import it.
 */

/** The short id of a card: this many characters from the start of its id. */
export const CARD_SHORT_ID_LENGTH = 8;

const SHORT_ID = new RegExp(`^[0-9a-f]{${CARD_SHORT_ID_LENGTH}}$`, "i");

/**
 * The prompt of a card. It names the project by its id, the one project identifier that the MCP
 * operations take, so the line works for a caller who reaches many projects.
 */
export function cardPrompt(card: { id: string; projectId: string }): string {
  return `Investigate Ratel card ${cardShortId(card.id)} in project ${card.projectId}. Tell me why it happened and draft a fix.`;
}

/** The first 8 characters of a card id, in lower case. */
export function cardShortId(cardId: string): string {
  return cardId.slice(0, CARD_SHORT_ID_LENGTH).toLowerCase();
}

export function isCardShortId(raw: string): boolean {
  return SHORT_ID.test(raw);
}
