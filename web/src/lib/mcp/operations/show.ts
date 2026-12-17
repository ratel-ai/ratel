import { z } from "zod";
import { McpOperationError } from "@/lib/mcp/errors";
import { projectIdParam } from "@/lib/mcp/operations/params";
import { defineOperation, type McpOperation } from "@/lib/mcp/registry";
import { blocksParam, resolveShow } from "@/lib/mcp/show/blocks";

/**
 * `show`: one small card in the chat, made of blocks (`lib/mcp/show/blocks.ts`) that Ratel reads
 * itself through the operations that already read them, as the same caller. It exists to draw its
 * view (`mcp-apps/views/show`), so only a client that shows views lists it.
 */
export function showOperations(): McpOperation[] {
  return [
    defineOperation({
      id: "show",
      domain: "observability",
      title: "Show a card",
      description:
        "Shows the person a small Ratel card in the chat, made of 1 to 4 blocks that Ratel reads itself: a query (as query_monitoring or run_rql take it), a run, the agent's health, a saved dashboard, the open Needs you cards. Call it where your reply needs the person to see the figures; most answers need no card. The result lists what the card shows: explain it, do not repeat it.",
      keywords: ["card", "chart", "figure", "visualize"],
      scope: "project",
      mutates: false,
      viewsOnly: true,
      params: z.object({
        projectId: projectIdParam,
        title: z.string().max(80).optional().describe("One line above the blocks."),
        blocks: blocksParam,
      }),
      async execute(ctx, params) {
        if (!ctx.call) throw new McpOperationError("internal", "show runs through dispatch.");
        const { summary, blocks } = await resolveShow(params, ctx.call, ctx.projectId);
        const title = params.title ?? null;
        return {
          data: { summary, title },
          ...(ctx.forView
            ? { view: { kind: "show", projectId: ctx.projectId, title, blocks } }
            : {}),
        };
      },
    }),
  ];
}
