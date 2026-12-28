import { getDb } from "@/lib/platform/db/client";
import { trackServerEvent } from "@/lib/platform/telemetry";
import { withDefinitions } from "../evals/actions";
import { evalsAccess } from "../evals/console-deps";
import { listScorers } from "../scorers/store";
import type { McpEvalApiDeps } from "./console-api";
import { mcpEvalDeps } from "./wiring";

/** The session routes of the page of an MCP server, over the real session and stores. */
export const mcpEvalApiDeps: McpEvalApiDeps = {
  ...evalsAccess,
  service: mcpEvalDeps,
  resolveScorers: (projectId, scorers) =>
    withDefinitions(projectId, scorers, {
      library: { projectScorers: (id) => listScorers(id, getDb()) },
    }),
  track: (event, { externalId, projectId, organizationId }, fields) =>
    trackServerEvent(
      event,
      { externalId, projectId, orgId: organizationId },
      { object_action: event, surface: "console", ...fields },
    ),
};
