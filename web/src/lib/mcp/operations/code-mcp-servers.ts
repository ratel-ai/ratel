import { z } from "zod";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { McpOperationError, notFound } from "@/lib/mcp/errors";
import { mcpEventContext } from "@/lib/mcp/operations/health";
import { projectScoped } from "@/lib/mcp/operations/params";
import { enabledForCaller } from "@/lib/mcp/operations/session-issue-tools";
import { defineOperation, type McpOperation, type OperationContext } from "@/lib/mcp/registry";
import type { FeatureFlagDeps } from "@/lib/platform/experimental-features";
import { trackServerEvent } from "@/lib/platform/telemetry";
import {
  type CodeMcpServerList,
  codeMcpServersEnabled,
  listCodeMcpServers,
  type McpServerLinkChoice,
  type McpServerLinkResult,
  mcpServerLinkChoiceSchema,
  setMcpServerLink,
} from "@/lib/views/repositories";

/**
 * The MCP servers in the code of linked repositories (`codeMcpServers`), as Settings >
 * Repositories shows them, and the correction of a link. Both call what the console calls.
 */
export type CodeMcpServerOperationDeps = {
  enabled(projectId: string): Promise<boolean>;
  list(projectId: string, repositoryId?: number): Promise<CodeMcpServerList>;
  setLink(
    projectId: string,
    serverId: string,
    choice: McpServerLinkChoice,
  ): Promise<McpServerLinkResult>;
  trackServerEvent: typeof trackServerEvent;
};

const liveDeps: CodeMcpServerOperationDeps = {
  enabled: (projectId) => codeMcpServersEnabled(projectId),
  list: (projectId, repositoryId) => listCodeMcpServers(projectId, { repositoryId }),
  setLink: (projectId, serverId, choice) => setMcpServerLink(projectId, serverId, choice),
  trackServerEvent,
};

/** The most tool names one server lists; `toolCount` has the whole number. */
const MAX_TOOLS = 100;

/** Whether the tools exist for this caller (`codeMcpServers`); each call checks its project too. */
export function codeMcpServersForCaller(
  auth: McpAuthContext,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  return enabledForCaller("codeMcpServers", auth, deps);
}

export function codeMcpServerOperations(
  deps: CodeMcpServerOperationDeps = liveDeps,
): McpOperation[] {
  return [
    defineOperation({
      id: "code_mcp_server_list",
      domain: "repositories",
      title: "List MCP servers in the code",
      description:
        "Use this tool to see the MCP servers that the code of linked repositories provides: entry point, framework, transports, tools, and the linked server key of the traces with the reasons, or why there is no link. moreTools: its files do not name all of its tools. list_mcp_servers gives the traffic of a key.",
      keywords: ["mcp servers in code", "detected mcp servers", "server repository"],
      scope: "project",
      mutates: false,
      params: z.object({
        ...projectScoped,
        repositoryId: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("GitHub's id of the repository. repository_list gives the ids."),
      }),
      async execute(ctx, params) {
        await requireEnabled(deps, ctx);
        const { servers, ...rest } = await deps.list(ctx.projectId, params.repositoryId);
        return {
          data: {
            servers: servers.map(({ tools, ...server }) => ({
              ...server,
              toolCount: tools.length,
              tools: tools.slice(0, MAX_TOOLS).map((tool) => tool.name),
            })),
            ...rest,
          },
          hint:
            servers.length > 0
              ? "Call code_mcp_server_update to correct a link."
              : "No MCP server in the code yet. Call code_agent_redetect with a repositoryId of repository_list: it reads the MCP servers too.",
        };
      },
    }),
    defineOperation({
      id: "code_mcp_server_update",
      domain: "repositories",
      title: "Correct the link of an MCP server",
      description:
        "Use this tool to correct which server of the traces an MCP server of the code is. link manual sets the serverKey that you give, none says that the server is not in the traces, and auto lets Ratel decide again. A manual link or none stays when Ratel reads the code again. Changes data.",
      keywords: ["link mcp server", "correct mcp server", "server key"],
      scope: "project",
      mutates: true,
      params: z.object({
        ...projectScoped,
        serverId: z
          .string()
          .uuid()
          .describe("The id of the MCP server. code_mcp_server_list gives it."),
        link: z.enum(["manual", "none", "auto"]),
        serverKey: z
          .string()
          .trim()
          .min(1)
          .max(256)
          .optional()
          .describe("With link manual: a key of serverKeys in code_mcp_server_list."),
      }),
      async execute(ctx, params) {
        await requireEnabled(deps, ctx);
        const choice = mcpServerLinkChoiceSchema.safeParse(
          params.link === "manual" || params.serverKey !== undefined
            ? { link: params.link, serverKey: params.serverKey }
            : { link: params.link },
        );
        if (!choice.success) {
          throw new McpOperationError(
            "invalid_params",
            "Give a serverKey with link manual, and only then.",
          );
        }
        const result = await deps.setLink(ctx.projectId, params.serverId, choice.data);
        if (!result.ok) throw refusalOf(result);
        const event = "feature.repositories.mcp_server_link_changed";
        const fields = { server_id: params.serverId, link: params.link, surface: "mcp" };
        ctx.logger.info(fields, event);
        await deps.trackServerEvent(event, mcpEventContext(ctx), fields);
        return {
          data: { serverId: params.serverId, link: params.link },
          hint: "Call code_mcp_server_list to see the link and its reasons.",
        };
      },
    }),
  ];
}

function refusalOf(result: Extract<McpServerLinkResult, { ok: false }>): Error {
  if (result.reason === "not_found") return notFound("MCP server of the code");
  if (result.reason === "key_taken") {
    return new McpOperationError(
      "conflict",
      `This serverKey is linked by hand to ${result.by}. Change that link first.`,
      { reason: "key_taken" },
    );
  }
  return new McpOperationError(
    "invalid_params",
    "No MCP server of the traces has this serverKey. Give one of serverKeys in code_mcp_server_list.",
    { reason: "unknown_key" },
  );
}

async function requireEnabled(
  deps: CodeMcpServerOperationDeps,
  ctx: OperationContext,
): Promise<void> {
  if (await deps.enabled(ctx.projectId)) return;
  throw new McpOperationError(
    "forbidden",
    "The MCP servers of the code are not on for this project (codeMcpServers).",
    { reason: "code_mcp_servers_off" },
  );
}
