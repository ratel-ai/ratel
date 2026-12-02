import {
  type AnswerOf,
  CLOUD_REMOTE_LIMITS,
  type CloudRemoteErrorCode,
  type RatelCloudClient,
  RatelCloudError,
  type SimulateRequest,
} from "@/lib/contracts/cloud-remote";
import {
  SIMULATOR_MODEL_REFUSALS,
  type SimulatorModelPort,
  type SimulatorModelRefusal,
  type SimulatorModelRequest,
} from "@/lib/contracts/simulator-model";

/**
 * The simulator model of an open-source install with a Ratel Cloud key (ADR-0015): one call of
 * `POST /simulate` for each simulated tool call, with a deadline. The prompt and the model stay in
 * Ratel Cloud. The core redacted the args and the examples; it holds {@link maxUsd} on its own
 * daily budget `tool_simulator` and settles at the usage of the answer, and it writes the
 * model-call line. The core sets it only for a project that turned Ratel Cloud on, when the key
 * is set and Ratel Cloud simulates for its organization.
 */
export type RemoteSimulatorModelDeps = {
  client: Pick<RatelCloudClient, "call">;
  /** The deadline of one try of the call. Default 60 seconds. */
  timeoutMs?: number;
};

/**
 * A call that Ratel Cloud did not answer. `usd` is 0 when Cloud refused it before any spend.
 * `refusal` is set when Cloud refused it for its organization (budget, quota or service off).
 */
export class RemoteSimulatorError extends Error {
  readonly refusal?: SimulatorModelRefusal;
  constructor(
    message: string,
    readonly code: CloudRemoteErrorCode | "unavailable",
    readonly usd?: number,
  ) {
    super(message);
    this.name = "RemoteSimulatorError";
    if ((SIMULATOR_MODEL_REFUSALS as readonly string[]).includes(code)) {
      this.refusal = code as SimulatorModelRefusal;
    }
  }
}

export const REMOTE_SIMULATOR = {
  provider: "ratel-cloud",
  model: "ratel-cloud-simulator",
} as const;

const DEFAULT_TIMEOUT_MS = 60_000;
/** The most one answer costs in USD: a fixed part, and a part for each example it reads. */
const MAX_USD_BASE = 0.05;
const MAX_USD_PER_EXAMPLE = 0.01;

export function createRemoteSimulatorModel(deps: RemoteSimulatorModelDeps): SimulatorModelPort {
  const maxUsd = (request: SimulatorModelRequest) =>
    MAX_USD_BASE +
    MAX_USD_PER_EXAMPLE * Math.min(request.examples.length, CLOUD_REMOTE_LIMITS.simulateExamples);
  return {
    ...REMOTE_SIMULATOR,
    maxUsd,
    async answer(request) {
      let answer: AnswerOf<"simulate">;
      try {
        answer = await deps.client.call("simulate", {
          body: wireRequest(request),
          timeoutMs: deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        });
      } catch (error) {
        throw simulatorError(error);
      }
      const { result, usage } = answer;
      // The core holds at most `maxUsd` for one answer: a larger cost is not settled.
      return { result, usage: { ...usage, usd: Math.min(usage.usd, maxUsd(request)) } };
    },
  };
}

/** The request as the contract takes it: plain JSON, at most the examples it allows. */
function wireRequest(request: SimulatorModelRequest): SimulateRequest {
  return {
    tool: request.tool,
    args: json(request.args),
    schema: json(request.schema),
    description: request.description,
    notes: request.notes,
    examples: request.examples
      .slice(0, CLOUD_REMOTE_LIMITS.simulateExamples)
      .map((example) => ({ args: json(example.args), result: json(example.result) })),
  };
}

/** A JSON value: `undefined` (no value) is `null`. */
function json(value: unknown): unknown {
  return value === undefined ? null : JSON.parse(JSON.stringify(value) ?? "null");
}

function simulatorError(error: unknown): RemoteSimulatorError {
  if (error instanceof RatelCloudError) {
    return new RemoteSimulatorError(
      `Ratel Cloud refused the simulated call (${error.code}): ${error.message}`,
      error.code,
      0,
    );
  }
  return new RemoteSimulatorError(
    "Ratel Cloud did not answer the simulated call in time.",
    "unavailable",
  );
}
