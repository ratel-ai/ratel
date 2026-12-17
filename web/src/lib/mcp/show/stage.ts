/**
 * PROTOTYPE (branch claude/mcp-show-stage): each `show` card is a stage, so the person can pin it in
 * the side panel and later answers change it there instead of drawing a new card in the chat.
 *
 * - `show` opens a stage for each card. While a card is pinned (its view, in the panel, reported a
 *   moment ago), `show` changes that card instead (pinnedFor), and its result says so.
 * - `update_pinned_card` takes show's blocks and changes the pinned card. It is bound to no view,
 *   so the host draws nothing in the chat. With nothing pinned it refuses.
 * - `stage_get({ stageId, since })` is app-only: the pinned view polls it and morphs when the
 *   version moves.
 *
 * The store is a Map in the process; a deployed server would keep stages per caller in a shared
 * store.
 */
import { z } from "zod";
import type { ShownBlock } from "@/lib/mcp/show/blocks";

export const STAGE_GET_TOOL = "stage_get";
export const UPDATE_PINNED_TOOL = "update_pinned_card";
export const UPDATE_PINNED_TITLE = "Update the pinned card";
export const UPDATE_PINNED_DESCRIPTION = `Changes the Ratel card the person pinned in the side panel, with the same blocks as show, and draws nothing in the chat. Use it while a card is pinned (show's result says so). With nothing pinned it refuses: call show.`;

/** A view report older than this is gone. */
export const STAGE_SEEN_MS = 60_000;
/** A pinned card reads about every 2 s: past this without a read, it is no longer pinned. */
export const STAGE_PINNED_MS = 10_000;
const MAX_STAGES = 50;

export const STAGE_GET_TITLE = "Read the pinned card";
export const STAGE_GET_DESCRIPTION = `Only the pinned card's view calls this: the card's current blocks, when its version moved past since.`;

/** Where a view is shown, as the host's display mode names it. */
export const SHOWN_AS = ["inline", "fullscreen", "pip"] as const;
export type ShownAs = (typeof SHOWN_AS)[number];

export const stageGetParams = z.object({
  projectId: z.string().optional(),
  stageId: z.string().min(1).max(32),
  view: z
    .string()
    .max(80)
    .optional()
    .describe("Diagnostics only: where the view is (its display mode, frame height)."),
  shownAs: z.enum(SHOWN_AS).optional().describe("The view's display mode, from the host context."),
  viewId: z
    .string()
    .max(40)
    .optional()
    .describe("One card's own id: a stage can have several cards."),
  inView: z
    .boolean()
    .optional()
    .describe("Whether the card is on screen: in the viewport and the page visible."),
  since: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("The version the view has; 0 or absent for all."),
});

export interface Stage {
  id: string;
  projectId: string;
  version: number;
  title: string | null;
  blocks: ShownBlock[];
  /** One line per block, as the model read them. */
  lines: string[];
  updatedAt: number;
  /** The caller that opened it (one MCP session), or null. */
  owner: string | null;
  /** Each card's last report, by its view id. */
  views: Map<string, { at: number; shownAs: ShownAs | null; inView: boolean }>;
}

type Content = Pick<Stage, "title" | "blocks" | "lines">;

export class StageStore {
  private readonly stages = new Map<string, Stage>();

  constructor(private readonly clock: () => number = Date.now) {}

  /** A new stage, holding the blocks of the call that drew it. */
  open(projectId: string, content: Content, owner: string | null = null): Stage {
    let id: string;
    do id = `s_${Math.floor(10 + Math.random() * 990)}`;
    while (this.stages.has(id));
    const stage: Stage = {
      id,
      projectId,
      version: 1,
      ...content,
      updatedAt: this.clock(),
      owner,
      views: new Map(),
    };
    this.stages.set(id, stage);
    // The oldest go first: a Map keeps its insertion order.
    while (this.stages.size > MAX_STAGES)
      this.stages.delete(this.stages.keys().next().value as string);
    return stage;
  }

  get(id: string, projectId: string): Stage | null {
    const stage = this.stages.get(id);
    return stage && stage.projectId === projectId ? stage : null;
  }

  /** New content for a stage, as its next version. */
  set(id: string, projectId: string, content: Content): Stage | null {
    const stage = this.get(id, projectId);
    if (!stage) return null;
    Object.assign(stage, content, { version: stage.version + 1, updatedAt: this.clock() });
    return stage;
  }

  /** A read by an open view, with where it is shown. */
  seen(stage: Stage, shownAs?: ShownAs, report?: { viewId: string; inView: boolean }): void {
    if (!report) return;
    stage.views.set(report.viewId, {
      at: this.clock(),
      shownAs: shownAs ?? null,
      inView: report.inView,
    });
    // Cards that stopped reading long ago are gone.
    for (const [id, view] of stage.views)
      if (this.clock() - view.at > STAGE_SEEN_MS) stage.views.delete(id);
  }

  /**
   * The card pinned in the side panel (a view of it whose last report, a moment ago, said
   * fullscreen or pip): this caller's own, the newest when there are several. Else the one card
   * pinned in the project, since a host can open a new session for the same chat; with two or
   * more of other callers', none.
   */
  pinnedFor(projectId: string, owner: string): Stage | null {
    const now = this.clock();
    const pinned = [...this.stages.values()].filter(
      (stage) =>
        stage.projectId === projectId &&
        [...stage.views.values()].some(
          (view) =>
            now - view.at <= STAGE_PINNED_MS && view.shownAs !== null && view.shownAs !== "inline",
        ),
    );
    const own = pinned
      .filter((stage) => stage.owner === owner)
      .sort((a, b) => b.updatedAt - a.updatedAt);
    return own[0] ?? (pinned.length === 1 ? pinned[0] : null);
  }
}

/** What the side panel draws of each block, with its room: more than the lines the model reads. */
const PANEL_SHOWS: Record<ShownBlock["kind"], string> = {
  number: "the figure with its trend and its change",
  chart: "the chart over the window",
  table: "the table",
  run: "the run step by step, with each step's timing, tokens and error",
  health: "the health score with its issues",
  dashboard: "the whole dashboard",
  cards: "the Needs you cards, with their actions",
};

export function panelShows(blocks: ShownBlock[]): string {
  return [...new Set(blocks.map((block) => PANEL_SHOWS[block.kind]))].join("; ");
}

/** The text of a show call that went to the card the person pinned in the side panel. */
export function stagePinnedText(stage: Stage): string {
  return [
    `The person has a Ratel card pinned in the side panel, and this went there. The panel now shows${stage.title ? ` "${stage.title}"` : ""}: ${panelShows(stage.blocks)}. Explain what it means in a few lines; do not write out what the panel shows. In short:`,
    ...stage.lines.map((line) => `- ${line}`),
    `While it stays pinned, change it with update_pinned_card (same blocks), which draws nothing in the chat. When a later question is about what the panel already shows, answer from it in a line.`,
  ].join("\n");
}

/** The model the view reads, in `_meta["sh.ratel/view"]`. */
export function stageView(stage: Stage) {
  return {
    kind: "show",
    projectId: stage.projectId,
    title: stage.title,
    blocks: stage.blocks,
    stage: {
      id: stage.id,
      version: stage.version,
      updatedAt: new Date(stage.updatedAt).toISOString(),
    },
  };
}
