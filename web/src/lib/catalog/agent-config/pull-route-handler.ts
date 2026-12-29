import { ifNoneMatchMatches } from "@/lib/catalog/wire-v2";
import type { hashApiKey as hashApiKeyFn } from "@/lib/platform/api-keys";
import { authenticateApiKey } from "@/lib/platform/api-keys/authenticate";
import type { ApiKeyScope } from "@/lib/platform/api-keys/scopes";
import type { isDbConfigured as isDbConfiguredFn } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import type {
  findActiveApiKeyByHash as findActiveApiKeyByHashFn,
  touchApiKey as touchApiKeyFn,
} from "@/lib/platform/projects/queries";
import type { setRequestLogContext as setRequestLogContextFn } from "@/lib/platform/request-log";
import { reportServerException } from "@/lib/platform/telemetry";
import type { publishedConfig as publishedConfigFn } from "./queries";
import { configVersionOf, type Revision, type WirePlaybook, type WirePrompt } from "./wire";

/**
 * `GET /v1/agent-config` (ADR-0019): the project's published prompts and models for the SDK,
 * with a project API key (`catalog:read`). The ETag comes from the published revisions alone,
 * so a client that is up to date gets its 304 without the server reading any prompt's text. An approved
 * playbook (ADR-0039) is one more revision and the field `playbook`. The
 * 200 body carries the version of the rows it serves, read in the same pass.
 */
export interface AgentConfigPullDeps {
  scope: ApiKeyScope;
  isDbConfigured: typeof isDbConfiguredFn;
  hashApiKey: typeof hashApiKeyFn;
  findActiveApiKeyByHash: typeof findActiveApiKeyByHashFn;
  touchApiKey: typeof touchApiKeyFn;
  publishedRevisions: (projectId: string) => Promise<Revision[]>;
  publishedConfig: (projectId: string) => ReturnType<typeof publishedConfigFn>;
  /** The approved playbook of the project. Null: there is none, and the body has no such field. */
  livePlaybook: (projectId: string) => Promise<LivePlaybook | null>;
  setRequestLogContext?: typeof setRequestLogContextFn;
  /**
   * Sandbox run tokens (#810). Only this route takes them: a run token reads the config of its
   * run's project, read-only, while the run lives, and nothing else.
   */
  runToken?: RunTokenConfig;
}

export type LivePlaybook = { id: string; playbook: WirePlaybook };

/**
 * How a sandbox run token reads the agent config. `promptPins` names, by prompt name, the prompt
 * version the run must get instead of the live one (a fix test's baseline or candidate).
 */
export interface RunTokenConfig {
  /** The live run of a token hash, or null (no such run, ended, or sandboxes off). */
  find(hash: string): Promise<{
    runId: string;
    projectId: string;
    promptPins: Record<string, string>;
  } | null>;
  /** The pinned versions as served prompts; `missing` names each pin that does not resolve. */
  pinned(
    projectId: string,
    pins: Record<string, string>,
  ): Promise<
    | { ok: true; prompts: { versionId: string; prompt: WirePrompt }[] }
    | { ok: false; missing: string[] }
  >;
  /** Keeps one read on the run. A failure here never fails the read. */
  record(read: ConfigRead): Promise<void>;
}

/** One agent-config read of a sandbox run: what it served, or why it refused. */
export type ConfigRead = {
  runId: string;
  projectId: string;
  ok: boolean;
  reason: string | null;
  prompts: { name: string; version: number; versionId: string | null; pinned: boolean }[];
};

const RUN_TOKEN_PREFIX = "rtl_run_";

const ERROR_STATUS = {
  unauthorized: 401,
  forbidden: 403,
  conflict: 409,
  unavailable: 503,
} as const;
type ErrorCode = keyof typeof ERROR_STATUS;

const logger = getLogger("catalog/agent-config-pull");

export async function handleAgentConfigPull(
  req: Request,
  deps: AgentConfigPullDeps,
): Promise<Response> {
  const authz = req.headers.get("authorization") ?? "";
  if (!/^Bearer\s+.+$/i.test(authz)) {
    return fail("unauthorized", "Missing or malformed Authorization: Bearer <key>.");
  }
  if (!deps.isDbConfigured()) {
    return fail("unavailable", "Agent config is not available. Database not configured.");
  }

  const runToken = deps.runToken;
  const presented = authz.replace(/^Bearer\s+/i, "").trim();
  if (runToken && presented.startsWith(RUN_TOKEN_PREFIX)) {
    return pullForRun(req, runToken, deps.hashApiKey(presented), deps);
  }

  const auth = await authenticateApiKey(authz, deps.scope, deps);
  if (!auth.ok) {
    if (auth.reason === "forbidden") return fail("forbidden", auth.message);
    if (auth.reason === "unavailable") return fail("unavailable", auth.message);
    return fail("unauthorized", "Invalid or revoked API key.");
  }
  const { projectId, id: apiKeyId } = auth.apiKey;
  deps.setRequestLogContext?.(req, { project_id: projectId });

  const inm = req.headers.get("if-none-match");
  const [revisions, live] = await Promise.all([
    deps.publishedRevisions(projectId),
    deps.livePlaybook(projectId),
  ]);
  const current = configVersionOf([...revisions, ...playbookRevision(live)]);
  if (ifNoneMatchMatches(inm, current.etag)) {
    await touchBestEffort(deps, apiKeyId, projectId);
    return new Response(null, { status: 304, headers: headers(current.etag) });
  }

  const config = await deps.publishedConfig(projectId);
  const served = configVersionOf([...config.revisions, ...playbookRevision(live)]);
  await touchBestEffort(deps, apiKeyId, projectId);
  if (ifNoneMatchMatches(inm, served.etag)) {
    return new Response(null, { status: 304, headers: headers(served.etag) });
  }
  return Response.json(
    {
      configVersion: served.hex,
      prompts: config.prompts,
      models: config.models,
      ...(live ? { playbook: live.playbook } : {}),
    },
    { headers: headers(served.etag) },
  );
}

/**
 * The config a sandbox run reads with its run token: the published config, with each pinned
 * prompt replaced by its pinned version. Each read is kept on the run, so a run that used its code
 * fallback (no read, or a refused one) shows on the run and in a fix test.
 */
async function pullForRun(
  req: Request,
  runToken: RunTokenConfig,
  hash: string,
  deps: AgentConfigPullDeps,
): Promise<Response> {
  const run = await runToken.find(hash);
  if (!run) return fail("unauthorized", "Invalid or revoked API key.");
  const { runId, projectId, promptPins } = run;
  deps.setRequestLogContext?.(req, { project_id: projectId });
  // A pinned text is the whole prompt that the test compares, so the live playbook stays out of it.
  const live = Object.keys(promptPins).length ? null : await deps.livePlaybook(projectId);
  const config = await deps.publishedConfig(projectId);
  const pinned = Object.keys(promptPins).length
    ? await runToken.pinned(projectId, promptPins)
    : { ok: true as const, prompts: [] };
  if (!pinned.ok) {
    const reason = `The pinned prompt versions of the run were not found: ${pinned.missing.join(", ")}.`;
    await recordBestEffort(runToken, { runId, projectId, ok: false, reason, prompts: [] });
    return fail("conflict", reason);
  }
  const byName = new Map(pinned.prompts.map((one) => [one.prompt.name, one]));
  const prompts = [
    ...config.prompts.filter((prompt) => !byName.has(prompt.name)),
    ...pinned.prompts.map((one) => one.prompt),
  ].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  // The pins are part of what is served, so a pinned read never matches the live ETag.
  const served = configVersionOf([
    ...config.revisions,
    ...pinned.prompts.map((one) => ({
      kind: "prompt" as const,
      id: `pin:${one.versionId}`,
      version: 0,
    })),
    ...playbookRevision(live),
  ]);
  await recordBestEffort(runToken, {
    runId,
    projectId,
    ok: true,
    reason: null,
    prompts: prompts.map((prompt) => ({
      name: prompt.name,
      version: prompt.version,
      versionId: byName.get(prompt.name)?.versionId ?? null,
      pinned: byName.has(prompt.name),
    })),
  });
  if (ifNoneMatchMatches(req.headers.get("if-none-match"), served.etag)) {
    return new Response(null, { status: 304, headers: headers(served.etag) });
  }
  return Response.json(
    {
      configVersion: served.hex,
      prompts,
      models: config.models,
      ...(live ? { playbook: live.playbook } : {}),
    },
    { headers: headers(served.etag) },
  );
}

function playbookRevision(live: LivePlaybook | null): Revision[] {
  return live ? [{ kind: "playbook", id: live.id, version: live.playbook.version }] : [];
}

async function recordBestEffort(runToken: RunTokenConfig, read: ConfigRead): Promise<void> {
  try {
    await runToken.record(read);
  } catch (error) {
    logger.error(
      { err: error, project_id: read.projectId, run_id: read.runId },
      "config read not recorded",
    );
  }
}

function fail(code: ErrorCode, message: string): Response {
  return Response.json({ error: { code, message } }, { status: ERROR_STATUS[code] });
}

function headers(etag: string): { ETag: string; "Cache-Control": string } {
  return { ETag: etag, "Cache-Control": "no-cache" };
}

async function touchBestEffort(
  deps: AgentConfigPullDeps,
  apiKeyId: string,
  projectId: string,
): Promise<void> {
  try {
    await deps.touchApiKey(apiKeyId);
  } catch (error) {
    logger.error({ err: error, project_id: projectId }, "agent config api key heartbeat failed");
    reportServerException(error, `project:${projectId}`, {
      module: "catalog/agent-config-pull",
      project_id: projectId,
    });
  }
}
