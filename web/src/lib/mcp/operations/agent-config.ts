import { z } from "zod";
import {
  type ActionResult,
  type AgentConfigActionDeps,
  defaultAgentConfigActionDeps,
  defaultPromptVersionDeps,
  modelActions,
  type PromptVersionDeps,
  promptActions,
  promptVersionActions,
  type Transition,
} from "@/lib/catalog/agent-config/actions";
import { AGENT_CONFIG_STATUSES, modelSettings } from "@/lib/catalog/agent-config/domain";
import type { ModelRecord, PromptRecord } from "@/lib/catalog/agent-config/serialize";
import { authDistinctId } from "@/lib/mcp/auth";
import { McpOperationError } from "@/lib/mcp/errors";
import { projectScoped, uuidParam } from "@/lib/mcp/operations/params";
import { defineOperation, type McpOperation } from "@/lib/mcp/registry";

/**
 * Prompts and Models over MCP (ADR-0019): the same actions as the Catalog's Prompts and Models
 * pages (`lib/views/agent-config/console-api.ts`), listed for every caller.
 */

export interface AgentConfigOperationDeps {
  actions(): AgentConfigActionDeps;
  /** A prompt's history and the publish of one version (RTL-2303). */
  versions?(): PromptVersionDeps;
}

export const defaultAgentConfigOperationDeps: AgentConfigOperationDeps = {
  actions: () => defaultAgentConfigActionDeps,
  versions: () => defaultPromptVersionDeps,
};

/** A candidate goes live only as the approval of its tested fix: never by a bare publish. */
const CANDIDATE_REFUSAL =
  "A candidate is published only by its fix's request, once its sandbox test passed: decide_fix_request with outcome approved and publish: true (Approve & publish). list_fix_requests shows the request; get_fix shows the test.";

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
    keywords: [`${transition} prompt`],
    scope: "project",
    mutates: true,
    contentAccess: "required",
    params: promptIdParams,
    async execute(ctx, params) {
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

/**
 * `publish_prompt`: publish the prompt as it is, or an older version of its history again
 * (`version`, a restore, RTL-2303). Always an explicit call. A candidate (`candidateId`) is
 * refused: it goes live only by "Approve & publish" of its tested fix (`decide_fix_request`), so no
 * path skips the test, the approval or the stale checks.
 */
function publishPrompt(deps: AgentConfigOperationDeps): McpOperation {
  const move = MOVES.publish;
  return defineOperation({
    id: "publish_prompt",
    domain: "writes",
    title: "Publish prompt",
    description: `${move.what("prompt")} Pass version to publish an older version again (a restore); it makes a new version. A candidate from list_prompt_versions is not published here: decide_fix_request with publish: true approves and publishes its tested fix.`,
    keywords: ["publish prompt", "restore prompt", "publish prompt version"],
    scope: "project",
    mutates: true,
    contentAccess: "required",
    params: promptIdParams.extend({
      version: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe("An older version to publish again (restore). Not with candidateId."),
      candidateId: uuidParam()
        .optional()
        .describe(
          "Refused: a candidate is published by decide_fix_request with publish: true, once its test passed.",
        ),
    }),
    async execute(ctx, params) {
      if (params.candidateId !== undefined) {
        throw new McpOperationError("conflict", CANDIDATE_REFUSAL, {
          reason: "candidate_needs_approval",
        });
      }
      if (params.version === undefined) {
        const prompt = unwrap(
          await promptActions.transition(
            ctx.projectId,
            params.promptId,
            "publish",
            { expectedVersion: params.expectedVersion },
            deps.actions(),
          ),
        );
        return { data: { prompt }, hint: move.hint("prompt") };
      }
      const actor = ctx.auth.kind === "project-agent" ? "project-agent" : authDistinctId(ctx.auth);
      const prompt = unwrap(
        await promptVersionActions.publish(
          ctx.projectId,
          params.promptId,
          {
            version: params.version,
            ...(params.expectedVersion !== undefined
              ? { expectedVersion: params.expectedVersion }
              : {}),
          },
          actor,
          (deps.versions ?? defaultAgentConfigOperationDeps.versions!)(),
        ),
      );
      return {
        data: { prompt },
        hint: `${move.hint("prompt")} list_prompt_versions shows the history; publish_prompt with an older version restores it.`,
      };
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
    keywords: [`${transition} model`],
    scope: "project",
    mutates: true,
    contentAccess: "none",
    params: modelIdParams,
    async execute(ctx, params) {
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
      contentAccess: "required",
      params: z.object({ ...projectScoped, status: statusParam }),
      async execute(ctx, params) {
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
      contentAccess: "required",
      params: z.object({ ...projectScoped, promptId: uuidParam() }),
      async execute(ctx, params) {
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
      keywords: ["new prompt", "system prompt"],
      scope: "project",
      mutates: true,
      contentAccess: "none",
      params: z.object({
        ...projectScoped,
        name: nameParam,
        description: z.string().optional().describe("What the prompt is for."),
        text: z.string().describe("The prompt as the model reads it, {{variables}} included."),
        status: z.enum(["draft", "published"]).optional(),
      }),
      async execute(ctx, { projectId: _projectId, ...body }) {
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
      contentAccess: "required",
      params: z.object({
        ...projectScoped,
        promptId: uuidParam(),
        expectedVersion: expectedVersionParam,
        name: nameParam.optional(),
        description: z.string().optional(),
        text: z.string().optional(),
      }),
      async execute(ctx, { projectId: _projectId, promptId, ...body }) {
        const prompt = unwrap(
          await promptActions.edit(ctx.projectId, promptId, body, deps.actions()),
        );
        return { data: { prompt } };
      },
    }),
    publishPrompt(deps),
    promptMove(deps, "archive"),
    defineOperation({
      id: "list_prompt_versions",
      domain: "catalog",
      title: "List prompt versions",
      description:
        "A prompt's history, newest first: each version it had (its text, status, what made it and who) and each candidate that waits to be published (candidate: true, no version yet). publish_prompt with version restores an older one; a candidate is published by decide_fix_request with publish: true.",
      keywords: ["prompt history", "prompt versions", "restore prompt", "prompt candidate"],
      scope: "project",
      mutates: false,
      contentAccess: "required",
      params: z.object({ ...projectScoped, promptId: uuidParam() }),
      async execute(ctx, params) {
        const versions = unwrap(
          await promptVersionActions.list(
            ctx.projectId,
            params.promptId,
            (deps.versions ?? defaultAgentConfigOperationDeps.versions!)(),
          ),
        );
        return {
          data: { count: versions.length, versions },
          hint: "Only the live prompt reaches the SDK. A candidate is never served until it is published.",
        };
      },
    }),

    defineOperation({
      id: "list_models",
      domain: "catalog",
      title: "List models",
      description:
        "The project's model settings in the Catalog (a provider, a model id and settings such as temperature), newest change first, with their status and version. The agent fetches the published ones through the SDK. Never a key.",
      keywords: ["models", "model settings", "llm", "agent config", "temperature"],
      scope: "project",
      mutates: false,
      contentAccess: "none",
      params: z.object({ ...projectScoped, status: statusParam }),
      async execute(ctx, params) {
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
      contentAccess: "none",
      params: z.object({ ...projectScoped, modelId: uuidParam() }),
      async execute(ctx, params) {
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
      keywords: ["new model", "choose model"],
      scope: "project",
      mutates: true,
      contentAccess: "none",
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
      contentAccess: "none",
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
        const model = unwrap(await modelActions.edit(ctx.projectId, modelId, body, deps.actions()));
        return { data: { model } };
      },
    }),
    modelMove(deps, "publish"),
    modelMove(deps, "archive"),
  ];
}
