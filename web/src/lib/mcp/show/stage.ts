/**
 * The pinned card (the `mcpApps` flag): the person can pin a card that `show` drew in the side
 * panel, and later answers change it there instead of drawing a new card in the chat.
 *
 * - While a card is pinned (cards.ts), `show` changes it instead, and its result says so.
 * - `update_pinned_card` takes show's blocks and changes the pinned card. It is bound to no view,
 *   so the host draws nothing in the chat. With nothing pinned it refuses.
 * - `stage_get({ stageId, since, shownAs })` is app-only: the pinned card's view reads it, which
 *   keeps the card pinned, and morphs when the version moved.
 */
import { z } from "zod";
import type { ShownBlock } from "@/lib/mcp/show/blocks";
import { SHOWN_AS, type ShowCard } from "@/lib/mcp/show/cards";

export const STAGE_GET_TOOL = "stage_get";
export const UPDATE_PINNED_TOOL = "update_pinned_card";
export const UPDATE_PINNED_TITLE = "Update the pinned card";
export const UPDATE_PINNED_DESCRIPTION = `Changes the Ratel card the person pinned in the side panel, with the same blocks as show and this chat's token, and draws nothing in the chat. Use it while a card is pinned (show's result says so). With nothing pinned it refuses: call show.`;

/** show's and update_pinned_card's chat token: show names it, and each later call passes it. */
export const chatParam = z
  .string()
  .regex(/^c_[0-9a-f]{8}$/)
  .optional()
  .describe(
    "This chat's token, from the result of its first show. Leave it out only on the first show of a chat.",
  );

/** The line each show result ends with: the chat's token, to pass back. */
export function chatTokenText(chat: string): string {
  return `In this chat, pass chat: "${chat}" to every later show and update_pinned_card.`;
}

export const STAGE_GET_TITLE = "Read the pinned card";
export const STAGE_GET_DESCRIPTION = `Only the pinned card's view calls this: the card's current blocks, when its version moved past since.`;

export const stageGetParams = z.object({
  stageId: z.string().min(1).max(40),
  shownAs: z.enum(SHOWN_AS).optional().describe("The view's display mode, from the host context."),
  since: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("The version the view has; 0 or absent for all."),
});

/** What the side panel draws of each block, with its room: more than the lines the model reads. */
const PANEL_SHOWS: Record<ShownBlock["kind"], string> = {
  number: "the figure with its trend and its change",
  chart: "the chart over the window",
  table: "the table",
  run: "the run step by step, with each step's timing, tokens and error",
  health: "the health score with its issues",
  dashboard: "the whole dashboard",
  cards: "the Needs you cards, with their actions",
  server: "the evals of the MCP server, with what stops them",
  spend: "the spend with what it paid for, and the calls with no price",
};

export function panelShows(blocks: ShownBlock[]): string {
  return [...new Set(blocks.map((block) => PANEL_SHOWS[block.kind]))].join("; ");
}

/** The text of a show call that went to the card the person pinned in the side panel. */
export function stagePinnedText(stage: ShowCard): string {
  return [
    `The person has a Ratel card pinned in the side panel, and this went there. The panel now shows${stage.title ? ` "${stage.title}"` : ""}: ${panelShows(stage.blocks)}. Explain what it means in a few lines; do not write out what the panel shows. In short:`,
    ...stage.lines.map((line) => `- ${line}`),
    `While it stays pinned, change it with update_pinned_card (same blocks and chat token), which draws nothing in the chat. When a later question is about what the panel already shows, answer from it in a line.`,
  ].join("\n");
}

/** The model the view reads, in `_meta["sh.ratel/view"]`. */
export function stageView(stage: ShowCard) {
  return {
    kind: "show",
    projectId: stage.projectId,
    title: stage.title,
    blocks: stage.blocks,
    stage: {
      id: stage.id,
      version: stage.version,
      updatedAt: stage.updatedAt.toISOString(),
    },
  };
}
