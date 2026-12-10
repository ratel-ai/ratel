import { z } from "zod";
import {
  type ActionResult,
  type AgentConfigActionDeps,
  defaultAgentConfigActionDeps,
  modelActions,
  promptActions,
  type Transition,
} from "@/lib/catalog/agent-config/actions";
import { AGENT_CONFIG_STATUSES, modelSettings } from "@/lib/catalog/agent-config/domain";
import {
  agentConfigEnabledForProject,
  agentConfigOrganizationIds,
} from "@/lib/catalog/agent-config/gate";
import type { ModelRecord, PromptRecord } from "@/lib/catalog/agent-config/serialize";
import { isProjectBound, type McpAuthContext } from "@/lib/mcp/auth";
import { McpOperationError } from "@/lib/mcp/errors";
import { projectScoped, uuidParam } from "@/lib/mcp/operations/params";
import { defineOperation, type McpOperation } from "@/lib/mcp/registry";

/**
 * Prompts and Models over MCP (ADR-0019): the same actions as the Catalog's Prompts and Models
 * pages (`lib/views/agent-config/console-api.ts`), behind the same `agentConfig` switch. Listed
 * only for a caller with the switch on (`agentConfigForCaller`), and each call checks the project.
 */

export interface AgentConfigOperationDeps {
  enabled(projectId: string): Promise<boolean>;
  actions(): AgentConfigActionDeps;
}

export const defaultAgentConfigOperationDeps: AgentConfigOperationDeps = {
  enabled: (projectId) => agentConfigEnabledForProject(projectId),
  actions: () => defaultAgentConfigActionDeps,
};

/** Whether the prompt and model tools are listed for a caller. A failed decision hides them. */
export async function agentConfigForCaller(auth: McpAuthContext): Promise<boolean> {
  try {
    if (isProjectBound(auth)) return await agentConfigEnabledForProject(auth.projectId);
    const organizations = auth.memberships.map(({ organizationId }) => ({ id: organizationId }));
    return (await agentConfigOrganizationIds(organizations)).length > 0;
  } catch {
    return false;
  }
}

const PREVIEW = 160;

/** A list row: the record without its full text, which `get_prompt` returns. */
function promptRow({ text, ...record }: PromptRecord) {
  return { ...record, preview: text.length > PREVIEW ? `${text.slice(0, PREVIEW)}…` : text };
}

/** The data of a result, or the MCP error its refusal maps to. */
function unwrap<T>(result: ActionResult<T>): T {
  if (result.ok) return result.data;
  const detail = result.issues ? { issues: result.issues } : {};
  if (result.refusal === "invalid") {
    throw new McpOperationError("invalid_params", result.message, detail);
  }
  if (result.refusal === "not_found") throw new McpOperationError("not_found", result.message);
  if (result.refusal === "limit") {
    throw new McpOperationError("quota_exceeded", result.message, { reason: "agent_config_items" });
  }
  throw new McpOperationError("conflict", result.message, { reason: result.refusal });
}

async function requireOn(deps: AgentConfigOperationDeps, projectId: string): Promise<void> {
  if (await deps.enabled(projectId)) return;
  throw new McpOperationError("forbidden", "Prompts and models are not on for this project.", {
    reason: "agent_config_off",
  });
}

const statusParam = z
  .enum(AGENT_CONFIG_STATUSES)
  .optional()
  .describe("Restrict to one lifecycle status. Only published items reach the SDK.");
const expectedVersionParam = z
  .number()
  .int()
  .min(1)
  .optional()
  .describe("The version you read. A newer one refuses the write (conflict); omitted, no guard.");
const nameParam = z.string().describe("kebab-case id the SDK asks for, unique among live items.");

const promptIdParams = z.object({
  ...projectScoped,
  promptId: uuidParam(),
  expectedVersion: expectedVersionParam,
});
const modelIdParams = z.object({
  ...projectScoped,
  modelId: uuidParam(),
  expectedVersion: expectedVersionParam,
});

const MOVES: Record<
  Transition,
  { verb: string; what: (noun: string) => string; hint: (noun: string) => string }
> = {
  publish: {
    verb: "Publish",
    what: (noun) =>
      `Publish a ${noun}: the SDK serves it from GET /v1/agent-config on its next check. Bumps its version.`,
    hint: (noun) =>
      `The SDK picks it up on its next check (every few minutes) or on refresh. archive_${noun} takes it out again.`,
  },
  archive: {
    verb: "Archive",
    what: (noun) =>
      `Archive a ${noun}: the SDK stops serving it and the agent falls back to the value in its code. Frees its name. There is no delete.`,
    hint: (noun) => `publish_${noun} brings it back.`,
  },
};

function promptMove(deps: AgentConfigOperationDeps, transition: Transition): McpOperation {
  const move = MOVES[transition];
  return defineOperation({
    id: `${transition}_prompt`,
    domain: "writes",
    title: `${move.verb} prompt`,
    description: move.what("prompt"),
    keywords: [transition, "prompt"],
    scope: "project",
    mutates: true,
    params: promptIdParams,
    async execute(ctx, params) {
      await requireOn(deps, ctx.projectId);
      const prompt = unwrap(
        await promptActions.transition(
          ctx.projectId,
          params.promptId,
          transition,
          { expectedVersion: params.expectedVersion },
          deps.actions(),
        ),
      );
      return { data: { prompt }, hint: move.hint("prompt") };
    },
  });
}

function modelMove(deps: AgentConfigOperationDeps, transition: Transition): McpOperation {
  const move = MOVES[transition];
  return defineOperation({
    id: `${transition}_model`,
    domain: "writes",
    title: `${move.verb} model`,
    description: move.what("model"),
    keywords: [transition, "model"],
    scope: "project",
    mutates: true,
    params: modelIdParams,
    async execute(ctx, params) {
      await requireOn(deps, ctx.projectId);
      const model = unwrap(
        await modelActions.transition(
          ctx.projectId,
          params.modelId,
          transition,
          { expectedVersion: params.expectedVersion },
          deps.actions(),
        ),
      );
      return { data: { model }, hint: move.hint("model") };
    },
  });
}

export function agentConfigOperations(
  deps: AgentConfigOperationDeps = defaultAgentConfigOperationDeps,
): McpOperation[] {
  return [
    defineOperation({
      id: "list_prompts",
      domain: "catalog",
      title: "List prompts",
      description:
        "The project's prompts in the Catalog (system prompts and instructions the agent fetches through the SDK), newest change first, with their status, version, {{variables}} and a preview of the text. get_prompt returns the full text.",
      keywords: ["prompts", "system prompt", "instructions", "agent config"],
      scope: "project",
      mutates: false,
      params: z.object({ ...projectScoped, status: statusParam }),
      async execute(ctx, params) {
        await requireOn(deps, ctx.projectId);
        const records = unwrap(
          await promptActions.list(ctx.projectId, { status: params.status }, deps.actions()),
        );
        return {
          data: { count: records.length, prompts: records.map(promptRow) },
          hint: "Only published prompts reach the SDK. get_prompt returns one in full.",
        };
      },
    }),
    defineOperation({
      id: "get_prompt",
      domain: "catalog",
      title: "Get prompt",
      description: "One prompt in full: its text, its {{variables}}, its status and its version.",
      keywords: ["one prompt", "prompt text"],
      scope: "project",
      mutates: false,
      params: z.object({ ...projectScoped, promptId: uuidParam() }),
      async execute(ctx, params) {
        await requireOn(deps, ctx.projectId);
        const prompt = unwrap(
          await promptActions.get(ctx.projectId, params.promptId, deps.actions()),
        );
        return { data: { prompt } };
      },
    }),
    defineOperation({
      id: "create_prompt",
      domain: "writes",
      title: "Create prompt",
      description:
        "Add a prompt to the Catalog. Write {{name}} where the agent fills a value at run time. A draft unless status is published.",
      keywords: ["create", "new prompt", "system prompt"],
      scope: "project",
      mutates: true,
      params: z.object({
        ...projectScoped,
        name: nameParam,
        description: z.string().optional().describe("What the prompt is for."),
        text: z.string().describe("The prompt as the model reads it, {{variables}} included."),
        status: z.enum(["draft", "published"]).optional(),
      }),
      async execute(ctx, { projectId: _projectId, ...body }) {
        await requireOn(deps, ctx.projectId);
        const prompt = unwrap(await promptActions.create(ctx.projectId, body, deps.actions()));
        return {
          data: { prompt },
          hint:
            prompt.status === "published"
              ? "Published: the SDK serves it on its next check."
              : "A draft: publish_prompt makes the SDK serve it.",
        };
      },
    }),
    defineOperation({
      id: "edit_prompt",
      domain: "writes",
      title: "Edit prompt",
      description:
        "Change a prompt's name, description or text. A published prompt changes for the agent on the SDK's next check. Pass the version you read as expectedVersion.",
      keywords: ["edit", "update prompt", "change prompt text"],
      scope: "project",
      mutates: true,
      params: z.object({
        ...projectScoped,
        promptId: uuidParam(),
        expectedVersion: expectedVersionParam,
        name: nameParam.optional(),
        description: z.string().optional(),
        text: z.string().optional(),
      }),
      async execute(ctx, { projectId: _projectId, promptId, ...body }) {
        await requireOn(deps, ctx.projectId);
        const prompt = unwrap(
          await promptActions.edit(ctx.projectId, promptId, body, deps.actions()),
        );
        return { data: { prompt } };
      },
    }),
    promptMove(deps, "publish"),
    promptMove(deps, "archive"),

    defineOperation({
      id: "list_models",
      domain: "catalog",
      title: "List models",
      description:
        "The project's model settings in the Catalog (a provider, a model id and settings such as temperature), newest change first, with their status and version. The agent fetches the published ones through the SDK. Never a key.",
      keywords: ["models", "model settings", "llm", "agent config", "temperature"],
      scope: "project",
      mutates: false,
      params: z.object({ ...projectScoped, status: statusParam }),
      async execute(ctx, params) {
        await requireOn(deps, ctx.projectId);
        const models = unwrap(
          await modelActions.list(ctx.projectId, { status: params.status }, deps.actions()),
        );
        return {
          data: { count: models.length, models },
          hint: "Only published models reach the SDK.",
        };
      },
    }),
    defineOperation({
      id: "get_model",
      domain: "catalog",
      title: "Get model",
      description: "One model setting in full: provider, model id, settings, status and version.",
      keywords: ["one model", "model settings"],
      scope: "project",
      mutates: false,
      params: z.object({ ...projectScoped, modelId: uuidParam() }),
      async execute(ctx, params) {
        await requireOn(deps, ctx.projectId);
        const model: ModelRecord = unwrap(
          await modelActions.get(ctx.projectId, params.modelId, deps.actions()),
        );
        return { data: { model } };
      },
    }),
    defineOperation({
      id: "create_model",
      domain: "writes",
      title: "Create model",
      description:
        "Add a model setting to the Catalog: a provider (anthropic, openai, …), a model id as the provider names it, and optional settings (temperature 0–2, topP 0–1, maxOutputTokens, or any other number, string or boolean the call takes). Never a key. A draft unless status is published.",
      keywords: ["create", "new model", "choose model"],
      scope: "project",
      mutates: true,
      params: z.object({
        ...projectScoped,
        name: nameParam,
        description: z.string().optional(),
        provider: z.string().describe("Lowercase provider id: anthropic, openai, google, bedrock…"),
        model: z.string().describe("The model id as the provider names it."),
        settings: modelSettings.optional(),
        status: z.enum(["draft", "published"]).optional(),
      }),
      async execute(ctx, { projectId: _projectId, ...body }) {
        await requireOn(deps, ctx.projectId);
        const model = unwrap(await modelActions.create(ctx.projectId, body, deps.actions()));
        return {
          data: { model },
          hint:
            model.status === "published"
              ? "Published: the SDK serves it on its next check."
              : "A draft: publish_model makes the SDK serve it.",
        };
      },
    }),
    defineOperation({
      id: "edit_model",
      domain: "writes",
      title: "Edit model",
      description:
        "Change a model setting's name, description, provider, model id or settings (settings are replaced whole). A published one changes for the agent on the SDK's next check.",
      keywords: ["edit", "switch model", "change model", "temperature"],
      scope: "project",
      mutates: true,
      params: z.object({
        ...projectScoped,
        modelId: uuidParam(),
        expectedVersion: expectedVersionParam,
        name: nameParam.optional(),
        description: z.string().optional(),
        provider: z.string().optional(),
        model: z.string().optional(),
        settings: modelSettings.optional(),
      }),
      async execute(ctx, { projectId: _projectId, modelId, ...body }) {
        await requireOn(deps, ctx.projectId);
        const model = unwrap(await modelActions.edit(ctx.projectId, modelId, body, deps.actions()));
        return { data: { model } };
      },
    }),
    modelMove(deps, "publish"),
    modelMove(deps, "archive"),
  ];
}
