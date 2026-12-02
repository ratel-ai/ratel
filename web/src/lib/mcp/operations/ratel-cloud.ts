import { z } from "zod";
import { McpOperationError } from "@/lib/mcp/errors";
import { mcpEventContext } from "@/lib/mcp/operations/health";
import { projectScoped } from "@/lib/mcp/operations/params";
import {
  actor,
  callerRole,
  editionKeysActAsAdmin,
  type KeysActAsAdmin,
} from "@/lib/mcp/operations/repositories";
import { defineOperation, type McpOperation } from "@/lib/mcp/registry";
import { trackServerEvent } from "@/lib/platform/telemetry";
import {
  loadRatelCloudSimulated,
  type RatelCloudSimulatedView,
  repositoriesEnabledForProject,
  type SetRatelCloudSimulatedResult,
  setRatelCloudSimulatedFor,
} from "@/lib/views/repositories";
import { ratelCloudStatus } from "@/lib/views/sandboxes/ratel-cloud-status";

/** What the tools of the project's setting `Use Ratel Cloud for simulated sandboxes` call. */
export type RatelCloudSimulatedDeps = {
  enabled(projectId: string): Promise<boolean>;
  keysActAsAdmin: KeysActAsAdmin;
  load(projectId: string): Promise<RatelCloudSimulatedView>;
  set(input: { projectId: string; on: boolean; by: string }): Promise<SetRatelCloudSimulatedResult>;
  trackServerEvent: typeof trackServerEvent;
};

const defaultSimulatedDeps: RatelCloudSimulatedDeps = {
  enabled: (projectId) => repositoriesEnabledForProject(projectId),
  keysActAsAdmin: editionKeysActAsAdmin,
  load: (projectId) => loadRatelCloudSimulated(projectId),
  set: (input) => setRatelCloudSimulatedFor(input),
  trackServerEvent,
};

/**
 * `get_ratel_cloud_status`: the Ratel Cloud section of the organization settings as a tool. It
 * calls the same read as the page (`ratelCloudStatus`), sends no request to Ratel Cloud when no
 * key is set, and never gives the key. In the Cloud composition, where the page is a 404, it gives
 * only that Cloud does not connect to itself: no provider and no choice.
 */
export function ratelCloudOperations(
  read: typeof ratelCloudStatus = ratelCloudStatus,
): McpOperation[] {
  return [
    defineOperation({
      id: "get_ratel_cloud_status",
      domain: "account",
      title: "Ratel Cloud connection",
      description:
        "Whether this self-hosted install is connected to Ratel Cloud (RATEL_CLOUD_API_KEY), which Ratel Cloud services are on, their quotas, what leaves the install for each service, and which provider runs the sandboxes now.",
      keywords: ["ratel cloud", "remote services", "sandbox provider", "connection"],
      scope: "organization",
      mutates: false,
      params: z.object({ ...projectScoped }),
      async execute() {
        const status = await read();
        if (!status.available) return { data: status, hint: status.message };
        const on = status.services.filter((service) => service.on).map((service) => service.title);
        return {
          data: status,
          hint:
            status.state === "connected"
              ? `${status.message} Services on: ${on.join(", ") || "none"}. Sandboxes run on: ${status.sandboxProvider}.`
              : status.message,
        };
      },
    }),
  ];
}

/**
 * `get_ratel_cloud_simulated` and `set_ratel_cloud_simulated`: the project's setting `Use Ratel
 * Cloud for simulated sandboxes`, as the wizard's Sandbox step and the settings section show and
 * change it (`setRatelCloudSimulatedAction`), behind the same flag and the same admin check. Like
 * the repository tools, they are listed only when the caller has `githubRepositories`.
 */
export function ratelCloudSimulatedOperations(
  simulated: RatelCloudSimulatedDeps = defaultSimulatedDeps,
): McpOperation[] {
  return [
    defineOperation({
      id: "get_ratel_cloud_simulated",
      domain: "repositories",
      title: "Ratel Cloud for simulated sandboxes",
      description:
        "Use this tool to read the project's setting Use Ratel Cloud for simulated sandboxes: whether it is on, who turned it on and when, what goes to Ratel Cloud while it is on, and whether Ratel Cloud builds and simulates for the project now. state is none (no RATEL_CLOUD_API_KEY: only Your image), consent (the setting is off) or on.",
      keywords: ["ratel cloud", "cloud simulated sandboxes", "consent", "builder", "simulator"],
      scope: "project",
      mutates: false,
      params: z.object({ ...projectScoped }),
      async execute(ctx) {
        await requireRepositories(simulated, ctx.projectId);
        const view = await simulated.load(ctx.projectId);
        return { data: view, hint: `${view.message} ${view.setting.disclosure}` };
      },
    }),
    defineOperation({
      id: "set_ratel_cloud_simulated",
      domain: "repositories",
      title: "Turn Ratel Cloud on or off for simulated sandboxes",
      description:
        "Use this tool to turn the project's setting Use Ratel Cloud for simulated sandboxes on or off. While it is on, the repository at the commit (no secret files, up to 200 MiB, else the agent's folder only), redacted trace examples and the tool calls go to Ratel Cloud. Off by default. Turning it on needs RATEL_CLOUD_API_KEY. Ratel records who turned it on and when. Needs a project admin. Changes data.",
      keywords: ["use ratel cloud", "cloud simulated sandboxes", "consent", "turn on"],
      scope: "project",
      mutates: true,
      params: z.object({
        ...projectScoped,
        on: z.boolean().describe("true turns it on, false turns it off."),
      }),
      async execute(ctx, params) {
        await requireRepositories(simulated, ctx.projectId);
        if ((await callerRole(ctx, simulated.keysActAsAdmin)) !== "admin") {
          throw new McpOperationError("forbidden", "Only a project admin can do this.", {
            reason: "not_admin",
          });
        }
        const result = await simulated.set({
          projectId: ctx.projectId,
          on: params.on,
          by: actor(ctx.auth),
        });
        if (!result.ok) {
          throw new McpOperationError("unavailable", result.message, { reason: result.reason });
        }
        const fields = { on: result.setting.on, surface: "mcp" };
        ctx.logger.info(fields, "feature.repositories.ratel_cloud_simulated_set");
        await simulated.trackServerEvent(
          "feature.repositories.ratel_cloud_simulated_set",
          mcpEventContext(ctx),
          fields,
        );
        return {
          data: result.setting,
          hint: result.setting.on
            ? `Ratel Cloud is on for this project. ${result.setting.disclosure}`
            : "Ratel Cloud is off for this project: nothing of it goes to Ratel Cloud.",
        };
      },
    }),
  ];
}

async function requireRepositories(deps: RatelCloudSimulatedDeps, projectId: string) {
  if (await deps.enabled(projectId)) return;
  throw new McpOperationError("forbidden", "Linked repositories are not on for this project.", {
    reason: "repositories_off",
  });
}
