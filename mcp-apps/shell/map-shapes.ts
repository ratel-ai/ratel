/**
 * A map's shapes, read through the app-only get_map_shapes when a view first draws that map
 * (web/src/lib/mcp/apps/map-atlases.ts), and kept for the view's life. The build swaps the console's
 * atlas imports for this (scripts/build.mts, map-shapes plugin); a read before the view is
 * connected waits for the connection.
 */
import type { ToolFailure, ToolSuccess } from "./state";

export const MAP_SHAPES_TOOL = "get_map_shapes";

type Call = (
  tool: string,
  args: Record<string, unknown>,
) => Promise<{ ok: true; value: ToolSuccess } | { ok: false; error: ToolFailure }>;

let connected: (call: Call) => void = () => undefined;
const ready = new Promise<Call>((resolve) => {
  connected = resolve;
});
const shapes = new Map<string, Promise<unknown>>();

/** The bridge hands over its tools/call once the host is connected. */
export function connectMapShapes(call: Call): void {
  connected(call);
}

export function mapShapes(map: string): Promise<unknown> {
  const known = shapes.get(map);
  if (known) return known;
  const read = ready
    .then((call) => call(MAP_SHAPES_TOOL, { map }))
    .then((result) => {
      if (!result.ok) throw new Error(`${map} map: ${result.error.message}`);
      if (!result.value.view) throw new Error(`${map} map: no shapes in the result`);
      return result.value.view;
    });
  // A failed read is tried again the next time the map is drawn.
  read.catch(() => shapes.delete(map));
  shapes.set(map, read);
  return read;
}
