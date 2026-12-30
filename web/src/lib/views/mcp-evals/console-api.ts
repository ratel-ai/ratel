import { z } from "zod";
import {
  forMember,
  type Member,
  type MemberAccessDeps,
  refuse,
  reply,
} from "@/lib/console/scope/member-access";
import type { ServerEventName, ServerEventProperties } from "@/lib/platform/telemetry";
import { type Done as Resolved, scorerBodySchema } from "../evals/actions";
import type { EvalScorer } from "../evals/domain/eval";
import { readJson } from "../evals/experiments-api";
import { evalHref } from "../evals/paths";
import {
  buildServer,
  checkServer,
  createServerEval,
  EVAL_KINDS,
  getServerHosts,
  type McpEvalDeps,
  permitHost,
  removeSecret,
  saveProfile,
  serverEvalSchema,
  setSecret,
  suggestCases,
} from "./service";

/**
 * The session routes of the page of an MCP server. Each one checks the member, the `evals` switch
 * and a support session, then calls the function that the MCP operation calls too (`service.ts`).
 * A secret value goes in and never comes out.
 */
export type McpEvalApiDeps = MemberAccessDeps & {
  service: () => McpEvalDeps;
  /** The scorers of the library, with the definitions that they have now. */
  resolveScorers(
    projectId: string,
    scorers: ReadonlyArray<z.output<typeof scorerBodySchema>>,
  ): Promise<Resolved<{ scorers: EvalScorer[] }>>;
  track(
    event: Extract<ServerEventName, `feature.mcp_evals.${string}`>,
    member: Member,
    fields: ServerEventProperties,
  ): Promise<void>;
};

const STATUS: Record<string, number> = {
  not_found: 404,
  not_admin: 403,
  not_ready: 409,
  invalid: 400,
  name_taken: 409,
  limit_reached: 429,
  not_configured: 503,
  no_content_access: 403,
};
const hostBodySchema = z.object({ host: z.string().max(300), permit: z.boolean() });
const profileBodySchema = z.record(z.string(), z.unknown());
const secretBodySchema = z.object({ value: z.string() });
const evalBodySchema = serverEvalSchema.extend({
  scorers: z.array(scorerBodySchema).min(1).max(50),
});

/** PUT /api/projects/[projectId]/evals/servers/[serverId]/profile */
export function handleSaveServerProfile(
  request: Request,
  projectId: string,
  serverId: string,
  deps: McpEvalApiDeps,
): Promise<Response> {
  return write(projectId, "save_profile", deps, async (member) => {
    const body = profileBodySchema.safeParse(await readJson(request));
    if (!body.success) return invalid(body.error);
    const saved = await saveProfile(
      member.projectId,
      serverId,
      { id: member.externalId, person: true, admin: member.role === "admin" },
      body.data,
      deps.service(),
    );
    if (!saved.ok) return refusal(saved);
    await deps.track("feature.mcp_evals.profile_saved", member, { server_id: serverId });
    return reply(200, { profile: saved.profile });
  });
}

/** GET /api/projects/[projectId]/evals/servers/[serverId]/hosts: the hosts, with their aliases. */
export function handleReadServerHosts(
  projectId: string,
  serverId: string,
  deps: McpEvalApiDeps,
): Promise<Response> {
  const span = { feature: "mcp_evals", operation: "read_hosts" } as const;
  return forMember(projectId, span, deps, async (member) => {
    const found = await getServerHosts(member.projectId, serverId, deps.service());
    return found.ok ? reply(200, { hosts: found.hosts }) : refusal(found);
  });
}

/** PUT /api/projects/[projectId]/evals/servers/[serverId]/hosts: one permission of one host. */
export function handlePermitServerHost(
  request: Request,
  projectId: string,
  serverId: string,
  deps: McpEvalApiDeps,
): Promise<Response> {
  return write(projectId, "permit_host", deps, async (member) => {
    const body = hostBodySchema.safeParse(await readJson(request));
    if (!body.success) return invalid(body.error);
    const done = await permitHost(
      member.projectId,
      serverId,
      member.externalId,
      body.data,
      deps.service(),
    );
    if (!done.ok) return refusal(done);
    const { permit } = body.data;
    await deps.track("feature.mcp_evals.host_permission_changed", member, {
      server_id: serverId,
      permit,
    });
    return reply(200, { host: done.host, permit });
  });
}

/** POST /api/projects/[projectId]/evals/servers/[serverId]/build */
export function handleBuildServer(
  projectId: string,
  serverId: string,
  deps: McpEvalApiDeps,
): Promise<Response> {
  return write(projectId, "build_server", deps, async (member) => {
    const asked = await buildServer(member.projectId, serverId, deps.service());
    if (!asked.ok) return refusal(asked);
    await deps.track("feature.mcp_evals.build_asked", member, { server_id: serverId });
    return reply(202, { commit: asked.commit });
  });
}

/** POST /api/projects/[projectId]/evals/servers/[serverId]/check: starts it and reads its tools. */
export function handleCheckServer(
  projectId: string,
  serverId: string,
  deps: McpEvalApiDeps,
): Promise<Response> {
  return write(projectId, "check_server", deps, async (member) => {
    const { organizationId, externalId } = member;
    const subject = { projectId: member.projectId, organizationId };
    const started = await checkServer(subject, serverId, externalId, deps.service());
    if (!started.ok) return refusal(started);
    await deps.track("feature.mcp_evals.check_started", member, { server_id: serverId });
    return reply(202, { runId: started.runId });
  });
}

/** PUT /api/projects/[projectId]/evals/servers/[serverId]/secrets/[name] */
export function handleSetServerSecret(
  request: Request,
  projectId: string,
  serverId: string,
  name: string,
  deps: McpEvalApiDeps,
): Promise<Response> {
  return forAdmin(projectId, "set_secret", deps, async (member) => {
    const body = secretBodySchema.safeParse(await readJson(request));
    // The message is our own: the issue could hold a part of the value.
    if (!body.success) return refuse(400, "invalid", "Give a value.");
    const saved = await setSecret(
      member.projectId,
      serverId,
      member.externalId,
      { name, value: body.data.value },
      deps.service(),
    );
    return saved.ok ? reply(200, { name }) : refusal(saved);
  });
}

/** DELETE /api/projects/[projectId]/evals/servers/[serverId]/secrets/[name] */
export function handleRemoveServerSecret(
  projectId: string,
  serverId: string,
  name: string,
  deps: McpEvalApiDeps,
): Promise<Response> {
  return forAdmin(projectId, "remove_secret", deps, async (member) => {
    const removed = await removeSecret(
      member.projectId,
      serverId,
      member.externalId,
      name,
      deps.service(),
    );
    return removed.ok ? reply(200, { name }) : refusal(removed);
  });
}

/** GET /api/projects/[projectId]/evals/servers/[serverId]/suggestions?kind=: cases from traces. */
export function handleSuggestCases(
  request: Request,
  projectId: string,
  serverId: string,
  deps: McpEvalApiDeps,
): Promise<Response> {
  const span = { feature: "mcp_evals", operation: "suggest_cases" } as const;
  return forMember(projectId, span, deps, async (member) => {
    const kind = z.enum(EVAL_KINDS).safeParse(new URL(request.url).searchParams.get("kind"));
    if (!kind.success) return refuse(400, "invalid", "kind: mcp_task or mcp_call.");
    const found = await suggestCases(member.projectId, serverId, kind.data, deps.service());
    return found.ok ? reply(200, { cases: found.cases }) : refusal(found);
  });
}

/** POST /api/projects/[projectId]/evals/servers/[serverId]/evals */
export function handleCreateServerEval(
  request: Request,
  projectId: string,
  serverId: string,
  deps: McpEvalApiDeps,
): Promise<Response> {
  return write(projectId, "create_eval", deps, async (member) => {
    const body = evalBodySchema.safeParse(await readJson(request));
    if (!body.success) return invalid(body.error);
    const resolved = await deps.resolveScorers(member.projectId, body.data.scorers);
    if (!resolved.ok) return refuse(400, resolved.reason, resolved.message);
    const made = await createServerEval(
      member.projectId,
      serverId,
      member.externalId,
      { ...body.data, scorers: resolved.scorers },
      deps.service(),
    );
    if (!made.ok) return refusal(made);
    await deps.track("feature.mcp_evals.eval_created", member, {
      server_id: serverId,
      kind: body.data.kind,
      rows: body.data.rows.length,
    });
    return reply(201, { evalId: made.evalId, href: evalHref(member.projectId, made.evalId) });
  });
}

function write(
  projectId: string,
  operation: string,
  deps: McpEvalApiDeps,
  work: (member: Member) => Promise<Response>,
): Promise<Response> {
  return forMember(projectId, { feature: "mcp_evals", operation }, deps, work, { write: true });
}

function forAdmin(
  projectId: string,
  operation: string,
  deps: McpEvalApiDeps,
  work: (member: Member) => Promise<Response>,
): Promise<Response> {
  return write(projectId, operation, deps, async (member) =>
    member.role === "admin"
      ? work(member)
      : refuse(403, "not_admin", "Only organization admins can change the secrets of a profile."),
  );
}

function refusal({ reason, message }: { reason: string; message: string }): Response {
  return refuse(STATUS[reason] ?? 400, reason, message);
}

function invalid(error: z.ZodError): Response {
  const issue = error.issues[0];
  const where = issue?.path.map(String).join(".");
  return refuse(400, "invalid", `${where ? `${where}: ` : ""}${issue?.message ?? "Invalid."}`);
}
