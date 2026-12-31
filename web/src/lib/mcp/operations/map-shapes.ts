import { z } from "zod";
import { MAP_ATLASES, type MapName } from "@/lib/mcp/apps/map-atlases";
import { defineOperation, type McpOperation } from "@/lib/mcp/registry";

/** The app-only tool a view reads a map's shapes through (mcp-apps/shell/map-shapes.ts). */
export const MAP_SHAPES_TOOL = "get_map_shapes";

export function mapShapesOperations(): McpOperation[] {
  return [
    defineOperation({
      id: MAP_SHAPES_TOOL,
      domain: "observability",
      title: "Get map shapes",
      description:
        "The outlines of a map (US states or the world's countries) as TopoJSON, for a view that draws a map of where requests come from.",
      keywords: ["map", "geography", "shapes"],
      scope: "none",
      mutates: false,
      contentAccess: "none",
      appOnly: true,
      params: z.object({
        map: z.enum(Object.keys(MAP_ATLASES) as [MapName, ...MapName[]]).describe("Which map."),
      }),
      async execute(_ctx, params) {
        const atlas = await MAP_ATLASES[params.map].load();
        // The shapes go to the view alone (_meta), never into text a model reads.
        return { data: { map: params.map }, view: atlas.default };
      },
    }),
  ];
}
