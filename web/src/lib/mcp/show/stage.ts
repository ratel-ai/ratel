/**
 * PROTOTYPE (branch claude/mcp-show-stage): the stage, one live `show` card that changes at each later
 * request instead of a new card in the chat each time: inline, in the host's expanded panel, or in
 * MCP fullscreen where the host offers it.
 *
 * - `show({ stage: true, … })` opens it, and the result names the stage's id for the model. The view
 *   goes fullscreen on its own only where the host offers it (Claude Code offers inline alone).
 * - `stage_set({ stageId, title?, blocks })` resolves blocks as `show` does (resolveShow) and stores
 *   them on the stage. It is bound to no view, so no card appears in the chat.
 * - `stage_get({ stageId, since })` is app-only: the open view polls it and morphs when the version
 *   moves.
 *
 * The store is a Map in the process. That is enough for the stdio demo server, which is one process
 * per Claude session; a deployed server would keep stages per caller in a shared store.
 */
import { z } from "zod";
import { blockSchema, type ShownBlock } from "@/lib/mcp/show/blocks";

export const STAGE_SET_TOOL = "stage_set";
export const STAGE_GET_TOOL = "stage_get";

/** After this long without a read from a view, the stage counts as nobody watching. */
export const STAGE_SEEN_MS = 60_000;
/** A card drawn this recently counts as seen until its view first reads it. */
export const STAGE_JUST_DRAWN_MS = 20_000;
/** A card open in the panel reads about every 2 s: past this without a read, it is no longer pinned. */
export const STAGE_PINNED_MS = 10_000;
const MAX_STAGES = 50;

export const STAGE_SHOW_PARAM = z
  .boolean()
  .optional()
  .describe(
    "Make the card live: it stays where it is and changes in place at each stage_set. Use it when the person asks to keep something in view or to follow figures while you talk.",
  );

export const STAGE_SHOW_DESCRIPTION = `With stage:true the card is live: for each later request about it, change it with stage_set. When stage_set answers applied:false (the card is out of the person's sight), call show with that stageId instead: a new card in the chat continues the same live card. The person can pin any card in the side panel: while one is pinned, show changes that card instead of drawing a new one, and its result says so.`;

export const STAGE_CONTINUE_PARAM = z
  .string()
  .max(32)
  .optional()
  .describe(
    "Continue this live card in a new card, after stage_set answered applied:false. The new card becomes the live one.",
  );

export const STAGE_SET_TITLE = "Change the live card";
export const STAGE_SET_DESCRIPTION = `Changes what a live Ratel card (opened by show with stage:true) shows: its title and its blocks, the same blocks as show, up to 6. The card changes in place, in the chat or in the side panel where the person expanded it, and no new card appears. Use it for each later request while the person follows that card. The server changes the card only where the person sees it (open in the side panel, or on screen in the chat); otherwise it answers applied:false and you call show with the same stageId, title and blocks, which draws a new card that continues it.`;

export const STAGE_GET_TITLE = "Read the live card";
export const STAGE_GET_DESCRIPTION = `Only the live card's view calls this: the stage's current blocks, when its version moved past since.`;

const TALL: ReadonlySet<ShownBlock["kind"]> = new Set([
  "chart",
  "table",
  "run",
  "health",
  "dashboard",
  "cards",
]);

export const stageSetParams = z.object({
  projectId: z.string().optional().describe("Default: the project of the credential."),
  stageId: z.string().min(1).max(32).describe("The stage's id, from the show call that opened it."),
  title: z.string().max(80).optional().describe("One line above the blocks."),
  change: z
    .string()
    .max(80)
    .optional()
    .describe(
      'What changed since the last version, in a few words ("Now split by model"). Shown at the top of the card.',
    ),
  blocks: z
    .array(blockSchema)
    .min(1)
    .max(6)
    .describe("1 to 6 blocks; at most 4 that are not number; a dashboard stays alone.")
    .superRefine((blocks, ctx) => {
      if (blocks.filter((block) => TALL.has(block.kind)).length > 4)
        ctx.addIssue({ code: "custom", message: "At most 4 blocks that are not number." });
      if (blocks.length > 1 && blocks.some((block) => block.kind === "dashboard"))
        ctx.addIssue({ code: "custom", message: "A dashboard block stays alone." });
    }),
});
export type StageSetParams = z.infer<typeof stageSetParams>;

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
  /** The model's line on what changed in this version, or null. */
  change: string | null;
  updatedAt: number;
  /** The last read by an open view (stage_get), or null before the first one. */
  seenAt: number | null;
  /** Where the view was shown at its last read that named it, or null. */
  shownAs: ShownAs | null;
  /** When the stage was last drawn as a new card (show). */
  drawnAt: number;
  /** The caller that opened it (one MCP session, one chat), or null. */
  owner: string | null;
  /** Each card's last report, by its view id. */
  views: Map<string, { at: number; shownAs: ShownAs | null; inView: boolean }>;
}

/** Edit the card the person sees, or draw a new one; the reason names the state read. */
export interface StageDecision {
  edit: boolean;
  reason: "panel_open" | "on_screen" | "just_drawn" | "not_in_view" | "nobody_watching";
}

/** What stage_set says about who sees the stage. */
export interface StagePresence {
  watched: boolean;
  shownAs: ShownAs | null;
  lastSeenAgoMs: number | null;
}

export class StageStore {
  private readonly stages = new Map<string, Stage>();

  constructor(private readonly clock: () => number = Date.now) {}

  /** A new stage, holding the blocks of the call that opened it. */
  open(
    projectId: string,
    content: Pick<Stage, "title" | "blocks" | "lines">,
    owner: string | null = null,
  ): Stage {
    let id: string;
    do id = `s_${Math.floor(10 + Math.random() * 990)}`;
    while (this.stages.has(id));
    const stage: Stage = {
      id,
      projectId,
      version: 1,
      ...content,
      change: null,
      updatedAt: this.clock(),
      seenAt: null,
      shownAs: null,
      drawnAt: this.clock(),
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

  set(
    id: string,
    projectId: string,
    content: Pick<Stage, "title" | "blocks" | "lines"> & { change?: string | null },
  ): Stage | null {
    const stage = this.get(id, projectId);
    if (!stage) return null;
    Object.assign(stage, content, {
      change: content.change ?? null,
      version: stage.version + 1,
      updatedAt: this.clock(),
    });
    return stage;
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

  /** A read by an open view; a read without a mode keeps the last one. */
  seen(stage: Stage, shownAs?: ShownAs, report?: { viewId: string; inView: boolean }): void {
    stage.seenAt = this.clock();
    if (shownAs) stage.shownAs = shownAs;
    if (report) {
      stage.views.set(report.viewId, {
        at: this.clock(),
        shownAs: shownAs ?? null,
        inView: report.inView,
      });
      // Cards that stopped reading long ago are gone.
      for (const [id, view] of stage.views)
        if (this.clock() - view.at > STAGE_SEEN_MS) stage.views.delete(id);
    }
  }

  /** The stage drawn again as a new card in the chat, with a new version. */
  redraw(
    id: string,
    projectId: string,
    content: Pick<Stage, "title" | "blocks" | "lines"> & { change?: string | null },
  ): Stage | null {
    const stage = this.set(id, projectId, content);
    if (stage) stage.drawnAt = this.clock();
    return stage;
  }

  /**
   * Whether a change goes to the card the person sees (stage_set edits it) or to a new card in
   * the chat (show with the stageId). Seen: a card open in the panel, or inline and on screen,
   * in the last minute; or a card drawn moments ago that has not read yet.
   */
  decide(stage: Stage): StageDecision {
    const now = this.clock();
    const fresh = [...stage.views.values()].filter((view) => now - view.at <= STAGE_SEEN_MS);
    if (fresh.some((view) => view.shownAs === "fullscreen" || view.shownAs === "pip"))
      return { edit: true, reason: "panel_open" };
    if (fresh.some((view) => view.inView)) return { edit: true, reason: "on_screen" };
    const readSinceDrawn = fresh.some((view) => view.at >= stage.drawnAt);
    if (!readSinceDrawn && now - stage.drawnAt <= STAGE_JUST_DRAWN_MS)
      return { edit: true, reason: "just_drawn" };
    return fresh.length > 0
      ? { edit: false, reason: "not_in_view" }
      : { edit: false, reason: "nobody_watching" };
  }

  /** Whether a view read the stage lately, where it was shown, and how long ago. */
  presence(stage: Stage): StagePresence {
    const ago = stage.seenAt === null ? null : this.clock() - stage.seenAt;
    return {
      watched: ago !== null && ago <= STAGE_SEEN_MS,
      shownAs: stage.shownAs,
      lastSeenAgoMs: ago,
    };
  }
}

/** The text of the show call that opened a stage. */
export function stageOpenedText(stage: Stage): string {
  return [
    `The person now sees a live Ratel card, stage ${stage.id}${stage.version > 1 ? ` (continued in a new card, version ${stage.version})` : ""}${stage.title ? ` "${stage.title}"` : ""}, right above your next sentence. It shows these figures; explain what they mean, do not repeat them:`,
    ...stage.lines.map((line) => `- ${line}`),
    `The card stays live: for each later request about it, call ${STAGE_SET_TOOL} with stageId "${stage.id}" and it changes in place while the person sees it; when stage_set answers applied:false, call show with stageId "${stage.id}" to continue it in a new card.`,
  ].join("\n");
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
    `The person has a Ratel card pinned in the side panel (stage ${stage.id}), so this went there and the chat shows only a short line. The panel now shows${stage.title ? ` "${stage.title}"` : ""}: ${panelShows(stage.blocks)}. Explain what it means in a few lines; do not write out what the panel shows. In short:`,
    ...stage.lines.map((line) => `- ${line}`),
    `While it stays pinned, change it with ${STAGE_SET_TOOL} and stageId "${stage.id}": it draws nothing in the chat. When a later question is about what the panel already shows, answer from it in a line.`,
  ].join("\n");
}

/** The text of stage_set: the card changed in place; where its view is shown is a hint, not a fact. */
export function stageSetText(stage: Stage, presence: StagePresence): string {
  const where = !presence.watched
    ? " No view of it has read it in the last minute, so the person may see the change only when they scroll back to the card or expand it."
    : presence.shownAs === "fullscreen"
      ? ` The person has it open in the side panel, which shows ${panelShows(stage.blocks)}; do not write that out.`
      : presence.shownAs === "inline"
        ? " It is inline in the chat, above your earlier messages; say that it changed."
        : "";
  const head = `The live card (stage ${stage.id}) now shows${stage.title ? ` "${stage.title}"` : ""}, changed in place; no new card appeared.${where} It shows these figures; explain what they mean, do not repeat them:`;
  return [head, ...stage.lines.map((line) => `- ${line}`)].join("\n");
}

/** The text of a stage_set the server did not apply: the person would not see the card change. */
export function stageNotAppliedText(stage: Stage, decision: StageDecision): string {
  const why =
    decision.reason === "not_in_view"
      ? "the card is in the chat but out of the person's sight"
      : "nobody has looked at the card in the last minute";
  return `Not applied: ${why}. Call show with stageId "${stage.id}" and the same title and blocks: a new card in the chat continues this live card, and the old one shows the same content if the person scrolls back to it.`;
}

/** A short line of each card's last report, for the log. */
export function viewsLine(stage: Stage, now: number): string {
  return (
    [...stage.views.entries()]
      .map(
        ([id, view]) =>
          `${id.slice(0, 4)}:${view.shownAs ?? "?"}${view.inView ? "+" : "-"}${Math.round((now - view.at) / 1000)}s`,
      )
      .join(",") || "none"
  );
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
      change: stage.change,
      updatedAt: new Date(stage.updatedAt).toISOString(),
    },
  };
}
