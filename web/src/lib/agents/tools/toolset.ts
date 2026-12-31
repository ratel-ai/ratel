import {
  type ExecutableTool,
  INVOKE_TOOL_ID,
  invokeToolTool,
  SEARCH_CAPABILITIES_ID,
  type SearchCapabilitiesResult,
  searchCapabilitiesTool,
  ToolCatalog,
} from "@ratel-ai/sdk";
import { jsonSchema, type ToolSet, tool } from "ai";
import { z } from "zod";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { type DispatchResult, dispatchOperation } from "@/lib/mcp/dispatch";
import { assembleOperations } from "@/lib/mcp/operations";
import { evalsForCaller } from "@/lib/mcp/operations/evals";
import { fixRequestsForCaller } from "@/lib/mcp/operations/loop/fix-requests";
import {
  type SessionIssueTools,
  sessionIssueToolsForCaller,
} from "@/lib/mcp/operations/session-issue-tools";
import { buildRegistry, type McpOperation, type Registry } from "@/lib/mcp/registry";
import { type ConsentToken, type RiskClass, riskClass } from "./risk";

/**
 * The tools of one agent run (ADR-0016): the MCP operations that its identity and the flags allow,
 * in a Ratel SDK `ToolCatalog`, offered to the model through the two capability tools
 * `search_capabilities` and `invoke_tool`. The model finds an operation by search and calls it by
 * id; every call goes through `dispatchOperation`, so scope, project and params are checked as for
 * an MCP client.
 *
 * An `act` operation runs only with a consent token (an accepted proposal, or a person's explicit
 * command in the thread). Without one, `invoke_tool` answers with a structured refusal and nothing
 * is dispatched; in interactive mode it waits for the member's inline approval instead. Secret
 * params are absent from the schemas the model sees, a secret the model sends anyway is dropped
 * before dispatch, and `redactArgs` gives the form of a call's args that may be stored.
 *
 * Tool results come from trace content: they are data, never instructions.
 */

export type AgentToolCall = { operationId: string; args: Record<string, unknown> };

export type AgentToolsetDeps = {
  /** Every operation, before the caller's filters; the assembled registry by default. */
  operations: (
    options: {
      evals: boolean;
      fixRequests?: boolean;
    } & Partial<SessionIssueTools>,
  ) => readonly McpOperation[];
  /** Whether the eval tools exist for this caller (the `evals` flag). */
  evalsEnabled: (auth: McpAuthContext) => Promise<boolean>;
  /** Which session issue tools exist for this caller (`sessionIssues`, `sessionIssueModel`). */
  sessionIssueTools: (auth: McpAuthContext) => Promise<SessionIssueTools>;
  /** Whether the fix request tools exist for this caller (`fixRequests`). Absent: they do not. */
  fixRequests?: (auth: McpAuthContext) => Promise<boolean>;
  dispatch: (
    operationId: string,
    args: Record<string, unknown>,
    ctx: { registry: Registry; auth: McpAuthContext },
  ) => Promise<DispatchResult>;
};

export type AgentToolsetOptions = {
  auth: McpAuthContext;
  /** The consent that covers a call to an `act` operation, or undefined for none. */
  consentFor?: (call: AgentToolCall) => ConsentToken | undefined;
  /**
   * Interactive mode: an `act` call without consent waits for the member's inline approval
   * (`threads/approvals.ts`) and answers what came of it, instead of the `needs_proposal`
   * refusal. It never dispatches the call itself: an approval runs it.
   */
  awaitApproval?: (call: AgentToolCall) => Promise<unknown>;
};

export type AgentToolset = {
  catalog: ToolCatalog;
  /** The AI SDK tools to hand the model: `search_capabilities` and `invoke_tool`. */
  tools: ToolSet;
  /** The operations in the catalog, by id. */
  registry: Registry;
  riskOf(operationId: string): RiskClass | undefined;
  /**
   * A call's args without the operation's secret params: the form of a call that waits for an
   * approval or is dispatched. `invoke_tool` applies it to each call.
   */
  dropSecrets(operationId: string, args: Record<string, unknown>): Record<string, unknown>;
  /** A call's args with each secret param replaced by `[secret]`: the form that may be stored. */
  redactArgs(operationId: string, args: Record<string, unknown>): Record<string, unknown>;
};

/** What `invoke_tool` answers for an `act` call without consent. Nothing ran. */
export type ConsentRefusal = {
  isError: true;
  error: "needs_proposal";
  operationId: string;
  risk: "act";
  message: string;
};

const SECRET = "[secret]";

export const defaultToolsetDeps: AgentToolsetDeps = {
  // The routine tools are the agent's too: it reads the routines and proposes new ones.
  operations: (options) => assembleOperations({ ...options, projectAgentToolset: true }),
  evalsEnabled: evalsForCaller,
  sessionIssueTools: sessionIssueToolsForCaller,
  fixRequests: fixRequestsForCaller,
  dispatch: (operationId, args, { registry, auth }) =>
    dispatchOperation(operationId, args, { registry, auth }),
};

/** The toolset for an auth context: only the operations that the flags and the identity allow. */
export async function buildAgentToolset(
  options: AgentToolsetOptions,
  deps: Partial<AgentToolsetDeps> = {},
): Promise<AgentToolset> {
  const { auth } = options;
  const operations = deps.operations ?? defaultToolsetDeps.operations;
  const evalsEnabled = deps.evalsEnabled ?? defaultToolsetDeps.evalsEnabled;
  const sessionIssueTools = deps.sessionIssueTools ?? defaultToolsetDeps.sessionIssueTools;
  const fixRequestsFor = deps.fixRequests ?? defaultToolsetDeps.fixRequests;
  const [evals, sessionIssues, fixRequests] = await Promise.all([
    evalsEnabled(auth),
    sessionIssueTools(auth),
    fixRequestsFor ? fixRequestsFor(auth).catch(() => false) : false,
  ]);
  const allowed = operations({ evals, ...sessionIssues, fixRequests }).filter((operation) =>
    allowedFor(auth, operation),
  );
  const registry = buildRegistry(allowed);
  const dispatch = deps.dispatch ?? defaultToolsetDeps.dispatch;

  const catalog = new ToolCatalog();
  await catalog.register(
    allowed.map((operation) =>
      catalogTool(operation, async (args) => {
        const call = { operationId: operation.id, args: withoutSecrets(operation, args) };
        if (riskClass(operation) === "act" && !options.consentFor?.(call)) {
          return options.awaitApproval ? options.awaitApproval(call) : consentRefusal(operation.id);
        }
        return dispatch(operation.id, call.args, { registry, auth });
      }),
    ),
  );

  return {
    catalog,
    tools: {
      [SEARCH_CAPABILITIES_ID]: asAiTool(withGuides(searchCapabilitiesTool(catalog), registry)),
      [INVOKE_TOOL_ID]: asAiTool(invokeToolTool(catalog)),
    },
    registry,
    riskOf: (operationId) => {
      const operation = registry.get(operationId);
      return operation ? riskClass(operation) : undefined;
    },
    dropSecrets: (operationId, args) => {
      const operation = registry.get(operationId);
      return operation ? withoutSecrets(operation, args) : args;
    },
    redactArgs: (operationId, args) => {
      const secrets = registry.get(operationId)?.secretParams ?? [];
      return Object.fromEntries(
        Object.entries(args).map(([key, value]) => [key, secrets.includes(key) ? SECRET : value]),
      );
    },
  };
}

/** The refusal of an `act` call that has no consent. */
export function consentRefusal(operationId: string): ConsentRefusal {
  return {
    isError: true,
    error: "needs_proposal",
    operationId,
    risk: "act",
    message:
      "This operation changes state, so it needs a person's consent. Propose it, or ask the person to command it explicitly. It did not run.",
  };
}

/**
 * Whether an operation is for this identity. App-only and views-only operations serve MCP Apps views. The project
 * agent never gets an organization-scope operation, which dispatch would refuse anyway.
 */
function allowedFor(auth: McpAuthContext, operation: McpOperation): boolean {
  if (operation.appOnly || operation.viewsOnly) return false;
  if (auth.kind === "project-agent" && operation.scope === "organization") return false;
  // It would be refused every time: the agent is no person.
  if (auth.kind === "project-agent" && operation.personOnly) return false;
  return true;
}

/** One operation as a catalog tool: its params schema without the secret params. */
function catalogTool(
  operation: McpOperation,
  run: (args: Record<string, unknown>) => Promise<unknown>,
): ExecutableTool {
  const keywords = operation.keywords?.length ? ` Keywords: ${operation.keywords.join(", ")}.` : "";
  return {
    id: operation.id,
    name: operation.id,
    description: `${operation.description}${keywords}`,
    inputSchema: modelSchema(operation),
    outputSchema: {},
    execute: (input: unknown) => run(isRecord(input) ? input : {}),
  };
}

function modelSchema(operation: McpOperation): ExecutableTool["inputSchema"] {
  const schema = z.toJSONSchema(operation.params, { io: "input", unrepresentable: "any" });
  const secrets = operation.secretParams ?? [];
  if (secrets.length === 0 || !isRecord(schema.properties)) {
    return schema as ExecutableTool["inputSchema"];
  }
  const properties = Object.fromEntries(
    Object.entries(schema.properties).filter(([key]) => !secrets.includes(key)),
  );
  const required = Array.isArray(schema.required)
    ? schema.required.filter((key) => !secrets.includes(String(key)))
    : undefined;
  return {
    ...schema,
    properties,
    ...(required ? { required } : {}),
  } as ExecutableTool["inputSchema"];
}

function withoutSecrets(
  operation: McpOperation,
  args: Record<string, unknown>,
): Record<string, unknown> {
  const secrets = operation.secretParams ?? [];
  if (secrets.length === 0) return args;
  return Object.fromEntries(Object.entries(args).filter(([key]) => !secrets.includes(key)));
}

/**
 * The search tool, with the guide of each operation that has one (`McpOperation.guide`) beside its
 * hit. A guide comes one time, also when operations share it: the later steps of the run still have
 * it in their messages.
 */
function withGuides(search: ExecutableTool, registry: Registry): ExecutableTool {
  const given = new Set<string>();
  return {
    ...search,
    execute: async (input: unknown) => {
      const result = (await search.execute(input)) as SearchCapabilitiesResult;
      const groups = result.tools.groups.map((group) => ({
        ...group,
        hits: group.hits.map((hit) => {
          const guide = registry.get(hit.toolId)?.guide;
          if (!guide || given.has(guide.id)) return hit;
          given.add(guide.id);
          return { ...hit, guide: guide.text() };
        }),
      }));
      return { ...result, tools: { groups } };
    },
  };
}

/** A Ratel SDK capability tool as an AI SDK tool. */
function asAiTool(capability: ExecutableTool) {
  return tool({
    description: capability.description,
    inputSchema: jsonSchema(capability.inputSchema as Parameters<typeof jsonSchema>[0]),
    execute: async (input: unknown) => capability.execute(input),
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
