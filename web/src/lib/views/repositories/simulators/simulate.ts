import {
  SIMULATOR_MODEL_REFUSALS,
  type SimulatorModelPort,
  type SimulatorModelRefusal,
  type SimulatorModelRequest,
} from "@/lib/contracts/simulator-model";
import type { UsageLimitsPort, UsageSubject } from "@/lib/contracts/usage-limits";
import { getLogger } from "@/lib/platform/logger";
import type { recordModelCall } from "@/lib/platform/model-call";
import { argsHash, nearestRecordings } from "./domain/args";
import type { RecordingRedactor } from "./domain/redact";
import type { DailySpend, SimulatorSource, SimulatorStore } from "./ports";

/** The model call's feature, in the model-call lines and the Cloud spend monitor. */
export const SIMULATE_FEATURE = "repositories_simulate";
/** The recordings the model reads, nearest first. */
export const MAX_EXAMPLES = 8;
/** The recordings the nearest are chosen from. */
const CANDIDATES = 200;

/** One call of a simulated tool, as the sandbox sends it. */
export type SimulateRequest = {
  tool: string;
  args: unknown;
  /** The input schema the code declares, used when Ratel has none. */
  schema?: unknown;
  description?: string;
};

/**
 * The answer and where it came from: `recorded` is a recorded call with the same args (no model
 * call), `model` is the simulator model's answer. `simulator` is the source of the tool's
 * simulator, or null when Ratel has none for this tool.
 */
export type SimulateAnswer = {
  ok: true;
  result: unknown;
  source: "recorded" | "model";
  simulator: SimulatorSource | null;
};

export type SimulateRefusal = {
  ok: false;
  /**
   * `simulator_budget`: today's budget is used; `no_simulator_model`: the edition supplies no
   * simulator model (the open-source edition); `model_failed`: the model gave no answer.
   * Ratel Cloud refused the call for its organization: `ratel_cloud_budget` (its daily simulator
   * budget is used), `ratel_cloud_quota` (a quota is reached), `ratel_cloud_off` (it does not
   * simulate for the organization, or it refused the key). `ratel_cloud_unavailable`: the project
   * uses Ratel Cloud and Ratel Cloud did not answer.
   */
  code:
    | "simulator_budget"
    | "no_simulator_model"
    | "model_failed"
    | "ratel_cloud_budget"
    | "ratel_cloud_quota"
    | "ratel_cloud_off"
    | "ratel_cloud_unavailable";
  message: string;
};

/**
 * Why a project that uses Ratel Cloud has no simulator model now: Ratel Cloud does not simulate
 * for the key or refused the key (`off`), or it did not answer (`unavailable`). `message` is for a
 * person and names Ratel Cloud.
 */
export type NoSimulatorModel = { reason: "off" | "unavailable"; message: string };

const NO_MODEL_CODE: Readonly<Record<NoSimulatorModel["reason"], SimulateRefusal["code"]>> = {
  off: "ratel_cloud_off",
  unavailable: "ratel_cloud_unavailable",
};

/** The refusal and the text a person reads for each refusal of the model's service. */
const SERVICE_REFUSAL: Readonly<
  Record<SimulatorModelRefusal, { code: SimulateRefusal["code"]; message: string }>
> = {
  budget_exceeded: {
    code: "ratel_cloud_budget",
    message:
      "The daily tool simulator budget of the Ratel Cloud organization is used. Run again tomorrow.",
  },
  quota_exceeded: {
    code: "ratel_cloud_quota",
    message: "A quota of the Ratel Cloud organization is reached. Run again when it resets.",
  },
  service_off: {
    code: "ratel_cloud_off",
    message: "Ratel Cloud does not simulate tool calls for this organization now.",
  },
};

export type SimulateDeps = {
  store: SimulatorStore;
  /** The edition's simulator model; null in the open-source edition. */
  model: SimulatorModelPort | null;
  /** Why `model` is null for a project that uses Ratel Cloud. Absent: `no_simulator_model`. */
  noModel?: NoSimulatorModel | null;
  limits: Pick<UsageLimitsPort, "dailyBudgetUsd">;
  spend: DailySpend;
  redactor: RecordingRedactor;
  recordModelCall: typeof recordModelCall;
  now: () => Date;
};

const logger = getLogger("repositories/simulators");

/**
 * Answers one simulated tool call: the newest recorded call with the same args (after the same
 * redaction as the recordings), else the edition's simulator model with the tool's schema,
 * description, the builder's notes and up to 8 nearest recordings. A model call Ratel pays holds the
 * most it can cost on the organization's daily budget `tool_simulator` first; with no room the call
 * is refused. The core records each model call.
 */
export async function simulateToolCall(
  subject: UsageSubject,
  request: SimulateRequest,
  deps: SimulateDeps,
): Promise<SimulateAnswer | SimulateRefusal> {
  const simulator = await deps.store.find(subject.projectId, request.tool);
  const args = deps.redactor.json(request.args);
  if (simulator) {
    const exact = await deps.store.exactRecording(simulator.id, argsHash(args));
    if (exact) {
      return { ok: true, result: exact.result, source: "recorded", simulator: simulator.source };
    }
  }
  if (!deps.model) {
    if (deps.noModel) {
      return { ok: false, code: NO_MODEL_CODE[deps.noModel.reason], message: deps.noModel.message };
    }
    return {
      ok: false,
      code: "no_simulator_model",
      message: "Simulated tool answers from a model are part of Ratel Cloud.",
    };
  }
  const recordings = simulator ? await deps.store.recentRecordings(simulator.id, CANDIDATES) : [];
  const prompt: SimulatorModelRequest = {
    tool: request.tool,
    description: simulator?.description ?? request.description ?? null,
    schema: simulator?.schema ?? request.schema ?? null,
    notes: simulator?.notes ?? null,
    examples: nearestRecordings(args, recordings, MAX_EXAMPLES),
    args,
  };
  return askModel(deps.model, subject, prompt, simulator?.source ?? null, deps);
}

async function askModel(
  model: SimulatorModelPort,
  subject: UsageSubject,
  prompt: SimulatorModelRequest,
  simulator: SimulatorSource | null,
  deps: SimulateDeps,
): Promise<SimulateAnswer | SimulateRefusal> {
  const { organizationId, projectId } = subject;
  const line = {
    provider: model.provider,
    model: model.model,
    feature: SIMULATE_FEATURE,
    payer: "ratel" as const,
    organizationId,
    projectId,
  };
  const day = deps.now().toISOString().slice(0, 10);
  const maxUsd = model.maxUsd(prompt);
  const limit = await deps.limits.dailyBudgetUsd(subject, "tool_simulator");
  if (limit !== null && !(await deps.spend.hold(organizationId, day, maxUsd, limit))) {
    deps.recordModelCall({ ...line, outcome: "refused_budget", durationMs: 0 });
    return {
      ok: false,
      code: "simulator_budget",
      message: `The tool simulator budget of this organization for today (${limit} USD) is used.`,
    };
  }
  let spent = maxUsd;
  const started = deps.now().getTime();
  try {
    const { result, usage } = await model.answer(prompt, subject);
    // A cost that is not a number of zero or more is not known: it keeps what it held.
    spent = Number.isFinite(usage.usd) && usage.usd >= 0 ? usage.usd : maxUsd;
    deps.recordModelCall({
      ...line,
      outcome: "ok",
      durationMs: deps.now().getTime() - started,
      inputTokens: usage.inputTokens ?? null,
      outputTokens: usage.outputTokens ?? null,
      costUsd: spent,
    });
    return { ok: true, result, source: "model", simulator };
  } catch (error) {
    // A call that was charged and gave no answer says what it cost; else it keeps what it held.
    const charged = (error as { usd?: unknown } | null)?.usd;
    const known = typeof charged === "number" && Number.isFinite(charged);
    if (known) spent = charged;
    deps.recordModelCall({
      ...line,
      outcome: "error",
      durationMs: deps.now().getTime() - started,
      error,
      ...(known ? { costUsd: charged } : {}),
    });
    // The error's text may quote the args: only its kind is logged.
    const kind = error instanceof Error ? error.constructor.name : typeof error;
    logger.warn({ project_id: projectId, reason: kind }, "tool simulator call failed");
    const refusal = refusalOf(error);
    if (refusal) return { ok: false, ...SERVICE_REFUSAL[refusal] };
    return { ok: false, code: "model_failed", message: "The simulator model gave no answer." };
  } finally {
    if (limit !== null) await deps.spend.settle(organizationId, day, maxUsd, spent);
  }
}

/** The refusal of the model's service that the error carries, or null for a failed call. */
function refusalOf(error: unknown): SimulatorModelRefusal | null {
  const refusal = (error as { refusal?: unknown } | null)?.refusal;
  return SIMULATOR_MODEL_REFUSALS.find((known) => known === refusal) ?? null;
}
