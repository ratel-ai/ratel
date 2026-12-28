import { z } from "zod";
import {
  AGENT_CONFIG_STATUSES,
  type AgentConfigKind,
  type AgentConfigStatus,
  createModelInput,
  createPromptInput,
  editModelInput,
  editPromptInput,
  transitionInput,
} from "./domain";
import type { ListFilter, MutationFailure, MutationResult } from "./queries";
import * as queries from "./queries";
import type { ModelConfig, NewModelConfig, NewPrompt, Prompt } from "./schema";
import {
  type ModelRecord,
  type PromptRecord,
  type PromptVersionRecord,
  serializeModel,
  serializePrompt,
  serializePromptVersion,
} from "./serialize";

/**
 * The agent-config actions: list, read, create, edit, publish and archive a prompt or a model.
 * The console's session routes (`lib/views/agent-config/console-api.ts`) and the MCP operations
 * (`lib/mcp/operations/agent-config.ts`) call these and nothing else, so both surfaces validate,
 * cap and word a refusal the same way. Who may call is the caller's check.
 */

export type Refusal =
  | "invalid"
  | "not_found"
  | "version_conflict"
  | "name_conflict"
  | "limit"
  | "stale_base";

export type ActionResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      refusal: Refusal;
      message: string;
      issues?: { path: string; message: string }[];
    };

/**
 * The most live (not archived) items of one kind in a project. The SDK fetches every published
 * one on start and on each change, so the cap keeps that body bounded.
 */
export const MAX_LIVE_ITEMS = 500;

export type AgentConfigActionDeps = Pick<
  typeof queries,
  | "listPrompts"
  | "getPrompt"
  | "countLivePrompts"
  | "createPrompt"
  | "updatePrompt"
  | "setPromptStatus"
  | "listModels"
  | "getModel"
  | "countLiveModels"
  | "createModel"
  | "updateModel"
  | "setModelStatus"
>;

export const defaultAgentConfigActionDeps: AgentConfigActionDeps = queries;

export type Transition = "publish" | "archive";

const TARGET: Record<Transition, AgentConfigStatus> = { publish: "published", archive: "archived" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What one kind needs to run the shared flows. */
interface KindSpec<Row, Rec, Create, Patch> {
  kind: AgentConfigKind;
  noun: string;
  create: z.ZodType<Create & { name: string }>;
  edit: z.ZodType<Patch & { expectedVersion?: number }>;
  serialize: (row: Row) => Rec;
  list: (deps: AgentConfigActionDeps, projectId: string, filter: ListFilter) => Promise<Row[]>;
  get: (deps: AgentConfigActionDeps, projectId: string, id: string) => Promise<Row | null>;
  count: (deps: AgentConfigActionDeps, projectId: string) => Promise<number>;
  insert: (
    deps: AgentConfigActionDeps,
    projectId: string,
    input: Create,
  ) => Promise<MutationResult<Row>>;
  update: (
    deps: AgentConfigActionDeps,
    projectId: string,
    id: string,
    expectedVersion: number | undefined,
    patch: Patch,
  ) => Promise<MutationResult<Row>>;
  setStatus: (
    deps: AgentConfigActionDeps,
    projectId: string,
    id: string,
    status: AgentConfigStatus,
    expectedVersion: number | undefined,
  ) => Promise<MutationResult<Row>>;
}

export interface KindActions<Rec> {
  list(
    projectId: string,
    filter: { status?: string | null },
    deps?: AgentConfigActionDeps,
  ): Promise<ActionResult<Rec[]>>;
  get(projectId: string, id: string, deps?: AgentConfigActionDeps): Promise<ActionResult<Rec>>;
  create(
    projectId: string,
    body: unknown,
    deps?: AgentConfigActionDeps,
  ): Promise<ActionResult<Rec>>;
  edit(
    projectId: string,
    id: string,
    body: unknown,
    deps?: AgentConfigActionDeps,
  ): Promise<ActionResult<Rec>>;
  transition(
    projectId: string,
    id: string,
    transition: Transition,
    body: unknown,
    deps?: AgentConfigActionDeps,
  ): Promise<ActionResult<Rec>>;
}

function invalid(error: z.ZodError, what: string): ActionResult<never> {
  return {
    ok: false,
    refusal: "invalid",
    message: `Invalid ${what}.`,
    issues: error.issues.map((issue) => ({
      path: issue.path.map(String).join("."),
      message: issue.message,
    })),
  };
}

function kindActions<Row, Rec, Create, Patch>(
  spec: KindSpec<Row, Rec, Create, Patch>,
): KindActions<Rec> {
  const notFound = (): ActionResult<never> => ({
    ok: false,
    refusal: "not_found",
    message: `No ${spec.noun} with that ID in this project.`,
  });
  const failed = (reason: MutationFailure, name?: string): ActionResult<never> => {
    if (reason === "not_found") return notFound();
    if (reason === "name_conflict") {
      return {
        ok: false,
        refusal: "name_conflict",
        message: name
          ? `A ${spec.noun} named ${name} already exists in this project.`
          : `A ${spec.noun} with that name already exists in this project.`,
      };
    }
    return {
      ok: false,
      refusal: "version_conflict",
      message: `This ${spec.noun} changed since you read it. Read it again and retry.`,
    };
  };
  const done = (result: MutationResult<Row>, name?: string): ActionResult<Rec> =>
    result.ok ? { ok: true, data: spec.serialize(result.row) } : failed(result.reason, name);

  return {
    async list(projectId, filter, deps = defaultAgentConfigActionDeps) {
      const status = filter.status ?? undefined;
      if (status !== undefined && !AGENT_CONFIG_STATUSES.includes(status as AgentConfigStatus)) {
        return { ok: false, refusal: "invalid", message: `Invalid status "${status}".` };
      }
      const rows = await spec.list(deps, projectId, {
        ...(status ? { status: status as AgentConfigStatus } : {}),
      });
      return { ok: true, data: rows.map(spec.serialize) };
    },

    async get(projectId, id, deps = defaultAgentConfigActionDeps) {
      if (!UUID.test(id)) return notFound();
      const row = await spec.get(deps, projectId, id);
      return row ? { ok: true, data: spec.serialize(row) } : notFound();
    },

    async create(projectId, body, deps = defaultAgentConfigActionDeps) {
      const parsed = spec.create.safeParse(body ?? {});
      if (!parsed.success) return invalid(parsed.error, spec.noun);
      if ((await spec.count(deps, projectId)) >= MAX_LIVE_ITEMS) {
        return {
          ok: false,
          refusal: "limit",
          message: `This project has ${MAX_LIVE_ITEMS} ${spec.noun}s that are not archived. Archive one first.`,
        };
      }
      return done(await spec.insert(deps, projectId, parsed.data), parsed.data.name);
    },

    async edit(projectId, id, body, deps = defaultAgentConfigActionDeps) {
      if (!UUID.test(id)) return notFound();
      const parsed = spec.edit.safeParse(body ?? {});
      if (!parsed.success) return invalid(parsed.error, "edit");
      const { expectedVersion, ...patch } = parsed.data;
      const name = (patch as { name?: string }).name;
      return done(await spec.update(deps, projectId, id, expectedVersion, patch as Patch), name);
    },

    async transition(projectId, id, transition, body, deps = defaultAgentConfigActionDeps) {
      if (!UUID.test(id)) return notFound();
      const parsed = transitionInput.safeParse(body ?? {});
      if (!parsed.success) return invalid(parsed.error, "request");
      return done(
        await spec.setStatus(deps, projectId, id, TARGET[transition], parsed.data.expectedVersion),
      );
    },
  };
}

type PromptCreate = Omit<NewPrompt, "projectId">;
type ModelCreate = Omit<NewModelConfig, "projectId">;

export const promptActions: KindActions<PromptRecord> = kindActions<
  Prompt,
  PromptRecord,
  PromptCreate,
  queries.PromptPatch
>({
  kind: "prompt",
  noun: "prompt",
  create: createPromptInput,
  edit: editPromptInput,
  serialize: serializePrompt,
  list: (deps, projectId, filter) => deps.listPrompts(projectId, filter),
  get: (deps, projectId, id) => deps.getPrompt(projectId, id),
  count: (deps, projectId) => deps.countLivePrompts(projectId),
  insert: (deps, projectId, input) => deps.createPrompt({ projectId, ...input }),
  update: (deps, projectId, id, version, patch) => deps.updatePrompt(projectId, id, version, patch),
  setStatus: (deps, projectId, id, status, expectedVersion) =>
    deps.setPromptStatus(projectId, id, status, { expectedVersion }),
});

export const modelActions: KindActions<ModelRecord> = kindActions<
  ModelConfig,
  ModelRecord,
  ModelCreate,
  queries.ModelPatch
>({
  kind: "model",
  noun: "model",
  create: createModelInput,
  edit: editModelInput,
  serialize: serializeModel,
  list: (deps, projectId, filter) => deps.listModels(projectId, filter),
  get: (deps, projectId, id) => deps.getModel(projectId, id),
  count: (deps, projectId) => deps.countLiveModels(projectId),
  insert: (deps, projectId, input) => deps.createModel({ projectId, ...input }),
  update: (deps, projectId, id, version, patch) => deps.updateModel(projectId, id, version, patch),
  setStatus: (deps, projectId, id, status, expectedVersion) =>
    deps.setModelStatus(projectId, id, status, { expectedVersion }),
});

/* — Prompt versions (RTL-2303) ——————————————————————————————————————————————————— */

export type PromptVersionDeps = Pick<typeof queries, "listPromptVersions" | "publishPromptVersion">;

export const defaultPromptVersionDeps: PromptVersionDeps = queries;

const publishVersionInput = z
  .object({
    version: z.number().int().min(1).optional(),
    candidateId: z.string().regex(UUID, "candidateId is a version id").optional(),
    expectedVersion: z.number().int().min(1).optional(),
  })
  .refine(
    (v) => (v.version === undefined) !== (v.candidateId === undefined),
    "pass exactly one of version (restore an older version) and candidateId (publish a candidate)",
  );

/**
 * A prompt's history and the explicit publish of one version (RTL-2303): a candidate that Ratel
 * proposed, or an older version again (a restore). The live prompt changes only here, and the
 * caller names who published.
 */
export const promptVersionActions = {
  async list(
    projectId: string,
    promptId: string,
    deps: PromptVersionDeps = defaultPromptVersionDeps,
  ): Promise<ActionResult<PromptVersionRecord[]>> {
    if (!UUID.test(promptId)) return promptNotFound();
    const rows = await deps.listPromptVersions(projectId, promptId);
    return { ok: true, data: rows.map(serializePromptVersion) };
  },

  async publish(
    projectId: string,
    promptId: string,
    body: unknown,
    actor: string | null,
    deps: PromptVersionDeps = defaultPromptVersionDeps,
  ): Promise<ActionResult<PromptRecord>> {
    if (!UUID.test(promptId)) return promptNotFound();
    const parsed = publishVersionInput.safeParse(body ?? {});
    if (!parsed.success) return invalid(parsed.error, "publish");
    const result = await deps.publishPromptVersion(projectId, promptId, {
      ...parsed.data,
      actor,
    });
    if (result.ok) return { ok: true, data: serializePrompt(result.row) };
    if (result.reason === "not_found") {
      return {
        ok: false,
        refusal: "not_found",
        message: "No such version of this prompt, or the candidate is published already.",
      };
    }
    if (result.reason === "stale_base") {
      return {
        ok: false,
        refusal: "stale_base",
        message:
          "The live prompt changed since this candidate was drafted. Draft it again on the live version.",
      };
    }
    if (result.reason === "name_conflict") {
      return {
        ok: false,
        refusal: "name_conflict",
        message: "Another live prompt has this name. Archive it first.",
      };
    }
    return {
      ok: false,
      refusal: "version_conflict",
      message: "This prompt changed since you read it. Read it again and retry.",
    };
  },
};

function promptNotFound(): ActionResult<never> {
  return { ok: false, refusal: "not_found", message: "No prompt with that ID in this project." };
}
