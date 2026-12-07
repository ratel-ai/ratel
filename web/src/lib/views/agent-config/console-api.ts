import {
  type ActionResult,
  type AgentConfigActionDeps,
  type KindActions,
  modelActions,
  promptActions,
  type Refusal,
  type Transition,
} from "@/lib/catalog/agent-config/actions";
import {
  forMember,
  type Member,
  type MemberAccessDeps,
  reply,
} from "@/lib/console/scope/member-access";

/**
 * The session routes of the Prompts and Models pages (ADR-0019). Each one checks the member, the
 * `agentConfig` switch and, for a write, a support session, then calls the action that the MCP
 * operation of the same name calls (`lib/catalog/agent-config/actions.ts`).
 */
export type AgentConfigApiDeps = MemberAccessDeps & {
  actions: () => AgentConfigActionDeps;
};

const STATUS: Record<Refusal, number> = {
  invalid: 400,
  not_found: 404,
  version_conflict: 409,
  name_conflict: 409,
  limit: 409,
};

function answer<T>(result: ActionResult<T>, created = false): Response {
  if (result.ok) return reply(created ? 201 : 200, result.data);
  return reply(STATUS[result.refusal], {
    error: result.refusal,
    message: result.message,
    ...(result.issues ? { issues: result.issues } : {}),
  });
}

async function readJson(request: Request): Promise<unknown> {
  return request.json().catch(() => undefined);
}

function access(
  projectId: string,
  operation: string,
  deps: AgentConfigApiDeps,
  work: (member: Member) => Promise<Response>,
  write = false,
): Promise<Response> {
  return forMember(projectId, { feature: "agent_config", operation }, deps, work, { write });
}

function list<R>(kind: KindActions<R>, noun: string) {
  return (request: Request, projectId: string, deps: AgentConfigApiDeps) =>
    access(projectId, `list_${noun}s`, deps, async (member) => {
      const status = new URL(request.url).searchParams.get("status");
      return answer(await kind.list(member.projectId, { status }, deps.actions()));
    });
}

function read<R>(kind: KindActions<R>, noun: string) {
  return (projectId: string, id: string, deps: AgentConfigApiDeps) =>
    access(projectId, `get_${noun}`, deps, async (member) =>
      answer(await kind.get(member.projectId, id, deps.actions())),
    );
}

function create<R>(kind: KindActions<R>, noun: string) {
  return (request: Request, projectId: string, deps: AgentConfigApiDeps) =>
    access(
      projectId,
      `create_${noun}`,
      deps,
      async (member) =>
        answer(await kind.create(member.projectId, await readJson(request), deps.actions()), true),
      true,
    );
}

function edit<R>(kind: KindActions<R>, noun: string) {
  return (request: Request, projectId: string, id: string, deps: AgentConfigApiDeps) =>
    access(
      projectId,
      `edit_${noun}`,
      deps,
      async (member) =>
        answer(await kind.edit(member.projectId, id, await readJson(request), deps.actions())),
      true,
    );
}

function move<R>(kind: KindActions<R>, noun: string, transition: Transition) {
  return (request: Request, projectId: string, id: string, deps: AgentConfigApiDeps) =>
    access(
      projectId,
      `${transition}_${noun}`,
      deps,
      async (member) =>
        answer(
          await kind.transition(
            member.projectId,
            id,
            transition,
            await readJson(request),
            deps.actions(),
          ),
        ),
      true,
    );
}

type Req = Request;
type Deps = AgentConfigApiDeps;

/** GET /api/projects/[projectId]/prompts[?status=]: the project's prompts, newest change first. */
export function handleListPrompts(request: Req, projectId: string, deps: Deps) {
  return list(promptActions, "prompt")(request, projectId, deps);
}
/** GET /api/projects/[projectId]/prompts/[id]. */
export function handleGetPrompt(projectId: string, id: string, deps: Deps) {
  return read(promptActions, "prompt")(projectId, id, deps);
}
/** POST /api/projects/[projectId]/prompts: a new prompt, a draft unless it says published. */
export function handleCreatePrompt(request: Req, projectId: string, deps: Deps) {
  return create(promptActions, "prompt")(request, projectId, deps);
}
/** PATCH /api/projects/[projectId]/prompts/[id] { expectedVersion?, ...fields }. */
export function handleEditPrompt(request: Req, projectId: string, id: string, deps: Deps) {
  return edit(promptActions, "prompt")(request, projectId, id, deps);
}
/** POST /api/projects/[projectId]/prompts/[id]/publish { expectedVersion? }: the SDK serves it. */
export function handlePublishPrompt(request: Req, projectId: string, id: string, deps: Deps) {
  return move(promptActions, "prompt", "publish")(request, projectId, id, deps);
}
/** POST /api/projects/[projectId]/prompts/[id]/archive { expectedVersion? }: out of the SDK's set. */
export function handleArchivePrompt(request: Req, projectId: string, id: string, deps: Deps) {
  return move(promptActions, "prompt", "archive")(request, projectId, id, deps);
}

/** GET /api/projects/[projectId]/models[?status=]. */
export function handleListModels(request: Req, projectId: string, deps: Deps) {
  return list(modelActions, "model")(request, projectId, deps);
}
/** GET /api/projects/[projectId]/models/[id]. */
export function handleGetModel(projectId: string, id: string, deps: Deps) {
  return read(modelActions, "model")(projectId, id, deps);
}
/** POST /api/projects/[projectId]/models. */
export function handleCreateModel(request: Req, projectId: string, deps: Deps) {
  return create(modelActions, "model")(request, projectId, deps);
}
/** PATCH /api/projects/[projectId]/models/[id]. */
export function handleEditModel(request: Req, projectId: string, id: string, deps: Deps) {
  return edit(modelActions, "model")(request, projectId, id, deps);
}
/** POST /api/projects/[projectId]/models/[id]/publish. */
export function handlePublishModel(request: Req, projectId: string, id: string, deps: Deps) {
  return move(modelActions, "model", "publish")(request, projectId, id, deps);
}
/** POST /api/projects/[projectId]/models/[id]/archive. */
export function handleArchiveModel(request: Req, projectId: string, id: string, deps: Deps) {
  return move(modelActions, "model", "archive")(request, projectId, id, deps);
}
