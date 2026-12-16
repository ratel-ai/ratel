/**
 * PROTOTYPE (branch claude/mcp-show-stage): the stage, one `show` view that the person keeps open in
 * the host's side panel (fullscreen display mode) and that changes at each later request, instead of
 * a new card in the chat each time.
 *
 * - `show({ stage: true, … })` opens it: the view goes to the side panel on its own, and the result
 *   names the stage's id for the model.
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

/** After this long without a read from the view, stage_set says the side panel seems closed. */
export const STAGE_SEEN_MS = 10_000;
const MAX_STAGES = 50;

export const STAGE_SHOW_PARAM = z
  .boolean()
  .optional()
  .describe(
    "Open the card as the stage: in the side panel, kept open, changed in place by stage_set. Use it when the person asks to keep something in view or to follow figures while you talk.",
  );

export const STAGE_SHOW_DESCRIPTION = `With stage:true the card opens in the side panel as the stage, which stays open while you talk: then change it with stage_set, never with another show.`;

export const STAGE_SET_TITLE = "Change the side panel";
export const STAGE_SET_DESCRIPTION = `Changes what the open Ratel side panel (the stage, opened by show with stage:true) shows: its title and its blocks, the same blocks as show, up to 6. The panel morphs in place and no card appears in the chat. Use it for each later request the person asks about while the panel is open; use show only for a card in the chat.`;

export const STAGE_GET_TITLE = "Read the side panel";
export const STAGE_GET_DESCRIPTION = `Only the side panel view calls this: the stage's current blocks, when its version moved past since.`;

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

export const stageGetParams = z.object({
  projectId: z.string().optional(),
  stageId: z.string().min(1).max(32),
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
  /** The last read by an open view (stage_get), or null before the first one. */
  seenAt: number | null;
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
      updatedAt: this.clock(),
      seenAt: null,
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
    content: Pick<Stage, "title" | "blocks" | "lines">,
  ): Stage | null {
    const stage = this.get(id, projectId);
    if (!stage) return null;
    Object.assign(stage, content, { version: stage.version + 1, updatedAt: this.clock() });
    return stage;
  }

  /** A read by the open view. */
  seen(stage: Stage): void {
    stage.seenAt = this.clock();
  }

  /** Whether a view read the stage lately, so the person likely sees it. */
  isWatched(stage: Stage): boolean {
    return stage.seenAt !== null && this.clock() - stage.seenAt <= STAGE_SEEN_MS;
  }
}

/** The text of the show call that opened a stage. */
export function stageOpenedText(stage: Stage): string {
  return [
    `The person now sees a Ratel side panel, stage ${stage.id}${stage.title ? ` "${stage.title}"` : ""}, which stays open while you talk. It shows these figures; explain what they mean, do not repeat them:`,
    ...stage.lines.map((line) => `- ${line}`),
    `To change what the side panel shows at a later request, call ${STAGE_SET_TOOL} with stageId "${stage.id}"; do not call show again for it.`,
  ].join("\n");
}

/** The text of stage_set: the panel changed in place, or it seems closed. */
export function stageSetText(stage: Stage, watched: boolean): string {
  const head = watched
    ? `The side panel (stage ${stage.id}) now shows${stage.title ? ` "${stage.title}"` : ""}, changed in place; no card appeared in the chat. It shows these figures; explain what they mean, do not repeat them:`
    : `Stage ${stage.id} now holds${stage.title ? ` "${stage.title}"` : ""}, but no open side panel has read it lately: the person may have closed it, and sees the change only when they reopen it. Say so, or call show for a card in the chat. It holds these figures:`;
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
      updatedAt: new Date(stage.updatedAt).toISOString(),
    },
  };
}
