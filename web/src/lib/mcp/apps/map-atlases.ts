/**
 * The atlases the console's GeographyChart draws, by the module it imports each one from. The
 * console loads each in its own chunk, only when a map is drawn; an MCP App view is one HTML
 * document with nothing to fetch, so its build swaps these modules for a read of the app-only
 * get_map_shapes (mcp-apps/scripts/build.mts) instead of carrying both (~220 KB) in every view.
 */
export const MAP_ATLASES = {
  "us-states": {
    module: "us-atlas/states-10m.json",
    load: () => import("us-atlas/states-10m.json"),
  },
  "world-countries": {
    module: "world-atlas/countries-110m.json",
    load: () => import("world-atlas/countries-110m.json"),
  },
} as const;

export type MapName = keyof typeof MAP_ATLASES;
