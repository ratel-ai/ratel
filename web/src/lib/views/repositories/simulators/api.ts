import { z } from "zod";
import type { SimulatorModelPort } from "@/lib/contracts/simulator-model";
import type { UsageSubject } from "@/lib/contracts/usage-limits";
import { hashApiKey } from "@/lib/platform/api-keys";
import {
  type NoSimulatorModel,
  type SimulateDeps,
  type SimulateRefusal,
  simulateToolCall,
} from "./simulate";

/** The most bytes one request body may have. */
export const MAX_BODY_BYTES = 256 * 1024;

const REFUSAL_STATUS: Readonly<Record<SimulateRefusal["code"], number>> = {
  simulator_budget: 429,
  no_simulator_model: 501,
  model_failed: 502,
  ratel_cloud_budget: 429,
  ratel_cloud_quota: 429,
  ratel_cloud_off: 403,
  ratel_cloud_unavailable: 503,
};

const bodySchema = z.object({
  tool: z.string().trim().min(1).max(200),
  args: z.unknown().optional(),
  schema: z.unknown().optional(),
  description: z.string().max(4_000).optional(),
});

export type SimulateApiDeps = {
  /** The `githubRepositories` switch is off for every project. */
  offForAll(): boolean;
  enabled(projectId: string): Promise<boolean>;
  /** The run of a token hash, while the run is `queued` or `running`. */
  runOfToken(tokenHash: string): Promise<{ id: string; projectId: string } | null>;
  organizationOf(projectId: string): Promise<string | null>;
  /**
   * The simulator model of the run's project, in place of `simulate.model`: the edition's, or
   * Ratel Cloud's for a project of an open-source install that turned it on. A
   * {@link NoSimulatorModel} when that project uses Ratel Cloud and Ratel Cloud gives no model now.
   * Absent: `simulate.model`.
   */
  modelOf?(projectId: string): Promise<SimulatorModelPort | NoSimulatorModel | null>;
  simulate: SimulateDeps;
};

/**
 * `POST /api/v1/sandbox-runs/[id]/simulate`: the answer of one simulated tool call of a running
 * sandbox run. The caller is the agent in the run's container, with the run token as its bearer
 * token: the token must be the token of this run, and the run must still be active (a smoke check
 * is the run of its version while the version prepares, with the version id). 404 with the
 * `githubRepositories` switch off; 401 for a bad token; 429 `simulator_budget` when today's budget
 * is used; 501 `no_simulator_model` when no recorded call matches and the edition supplies no
 * simulator model (the open-source edition); 502 `model_failed` when the model gave no answer.
 * When Ratel Cloud refused the call for its organization: 429 `ratel_cloud_budget` or
 * `ratel_cloud_quota`, 403 `ratel_cloud_off`. For a project that uses Ratel Cloud: 403
 * `ratel_cloud_off` when Ratel Cloud does not simulate for the key or refused the key, 503
 * `ratel_cloud_unavailable` when it did not answer. The body is `{tool, args, schema?,
 * description?}`; the answer is `{result, source, simulator}`.
 */
export async function handleSimulate(
  req: Request,
  runId: string,
  deps: SimulateApiDeps,
): Promise<Response> {
  if (deps.offForAll()) return error(404, "not_found", "Not found.");
  const token = bearer(req);
  const run = token ? await deps.runOfToken(hashApiKey(token)) : null;
  if (!run || run.id !== runId) {
    return error(401, "unauthorized", "The run token is missing, wrong or no longer valid.");
  }
  if (!(await deps.enabled(run.projectId))) return error(404, "not_found", "Not found.");
  const organizationId = await deps.organizationOf(run.projectId);
  if (!organizationId) return error(404, "not_found", "Not found.");

  const text = await req.text();
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) {
    return error(413, "too_large", `The body is larger than ${MAX_BODY_BYTES} bytes.`);
  }
  const parsed = bodySchema.safeParse(parseJson(text));
  if (!parsed.success) {
    return error(400, "invalid_request", "The body must be {tool, args, schema?, description?}.");
  }
  const subject: UsageSubject = { organizationId, projectId: run.projectId };
  const simulate = deps.modelOf
    ? withModel(deps.simulate, await deps.modelOf(run.projectId))
    : deps.simulate;
  const answer = await simulateToolCall(
    subject,
    { ...parsed.data, args: parsed.data.args ?? {} },
    simulate,
  );
  if (answer.ok) {
    return json(200, { result: answer.result, source: answer.source, simulator: answer.simulator });
  }
  return error(REFUSAL_STATUS[answer.code], answer.code, answer.message);
}

/** The deps of the call with the model of the run's project, or why that project has none. */
function withModel(
  simulate: SimulateDeps,
  model: SimulatorModelPort | NoSimulatorModel | null,
): SimulateDeps {
  if (model && "reason" in model) return { ...simulate, model: null, noModel: model };
  return { ...simulate, model };
}

function bearer(req: Request): string | null {
  const header = req.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function error(status: number, code: string, message: string): Response {
  return json(status, { error: code, message });
}

function json(status: number, body: unknown): Response {
  return Response.json(body, { status, headers: { "cache-control": "private, no-store" } });
}
