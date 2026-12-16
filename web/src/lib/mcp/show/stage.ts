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
import { blockSchema, type ShownBlock } from "@/lib/mcp/show/show";

export const STAGE_SET_TOOL = "stage_set";
export const STAGE_GET_TOOL = "stage_get";

/** After this long without a read from a view, the stage counts as nobody watching. */
export const STAGE_SEEN_MS = 60_000;
const MAX_STAGES = 50;

export const STAGE_SHOW_PARAM = z
  .boolean()
  .optional()
  .describe(
    "Make the card live: it stays where it is and changes in place at each stage_set. Use it when the person asks to keep something in view or to follow figures while you talk.",
  );

export const STAGE_SHOW_DESCRIPTION = `With stage:true the card is live: for each later request about it, change it with stage_set, never with another show. The person can expand it into the side panel; it changes there too.`;

export const STAGE_SET_TITLE = "Change the live card";
export const STAGE_SET_DESCRIPTION = `Changes what a live Ratel card (opened by show with stage:true) shows: its title and its blocks, the same blocks as show, up to 6. The card changes in place, in the chat or in the side panel where the person expanded it, and no new card appears. Use it for each later request while the person follows that card; use show only for a new card. The result says where the card is shown (shownAs) and how long ago its view last read it.`;

export const STAGE_GET_TITLE = "Read the live card";
export const STAGE_GET_DESCRIPTION = `Only the live card's view calls this: the stage's current blocks, when its version moved past since.`;

const TALL: ReadonlySet<ShownBlock["kind"]> = new Set([
  "chart",
  "table",
  "run",
  "health",
  "dashboard",
]);

export const stageSetParams = z.object({
  projectId: z.string().optional().describe("Default: the project of the credential."),
  stageId: z.string().min(1).max(32).describe("The stage's id, from the show call that opened it."),
  title: z.string().max(80).optional().describe("One line above the blocks."),
  change: z
    .string()
    .max(80)
    .optional()
    .describe('What changed since the last version, in a few words ("Now split by model"). Shown at the top of the card.'),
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
  shownAs: z
    .enum(SHOWN_AS)
    .optional()
    .describe("The view's display mode, from the host context."),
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
  open(projectId: string, content: Pick<Stage, "title" | "blocks" | "lines">): Stage {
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

  /** A read by the open view; a read without a mode keeps the last one. */
  seen(stage: Stage, shownAs?: ShownAs): void {
    stage.seenAt = this.clock();
    if (shownAs) stage.shownAs = shownAs;
  }

  /** Whether a view read the stage lately, where it was shown, and how long ago. */
  presence(stage: Stage): StagePresence {
    const ago = stage.seenAt === null ? null : this.clock() - stage.seenAt;
    return { watched: ago !== null && ago <= STAGE_SEEN_MS, shownAs: stage.shownAs, lastSeenAgoMs: ago };
  }
}

/** The text of the show call that opened a stage. */
export function stageOpenedText(stage: Stage): string {
  return [
    `The person now sees a live Ratel card, stage ${stage.id}${stage.title ? ` "${stage.title}"` : ""}, right above your next sentence. It shows these figures; explain what they mean, do not repeat them:`,
    ...stage.lines.map((line) => `- ${line}`),
    `The card stays live: for each later request about it, call ${STAGE_SET_TOOL} with stageId "${stage.id}" and it changes in place, in the chat or in the side panel if the person expands it (⤢). Do not call show again for it.`,
  ].join("\n");
}

/** The text of stage_set: the card changed in place; where its view is shown is a hint, not a fact. */
export function stageSetText(stage: Stage, presence: StagePresence): string {
  const where = !presence.watched
    ? " No view of it has read it in the last minute, so the person may see the change only when they scroll back to the card or expand it."
    : presence.shownAs === "fullscreen"
      ? " The person has it open in the side panel."
      : presence.shownAs === "inline"
        ? " It is inline in the chat, above your earlier messages; say that it changed."
        : "";
  const head = `The live card (stage ${stage.id}) now shows${stage.title ? ` "${stage.title}"` : ""}, changed in place; no new card appeared.${where} It shows these figures; explain what they mean, do not repeat them:`;
  return [head, ...stage.lines.map((line) => `- ${line}`)].join("\n");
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
