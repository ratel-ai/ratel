import { featureEnabled } from "@/lib/platform/experimental-features";
import { type OfferedWidgets, offeredWidgets } from "./domain/layout";

/**
 * The widgets that a project offers, for every surface that reads or changes a layout: the web, MCP
 * and the agent. `setup`: the reader has the agent's block. The default height of the map depends
 * on `isometricMap`.
 */
export async function offeredIn(
  project: { id: string; organizationId: string },
  { setup }: { setup: boolean },
): Promise<OfferedWidgets> {
  const isometricMap = await featureEnabled("isometricMap", {
    organizationId: project.organizationId,
    projectId: project.id,
  });
  return offeredWidgets({ setup, isometricMap });
}
