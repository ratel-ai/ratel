import type { SimulatorModelPort, SimulatorModelRequest } from "./simulator-model";

export type FakeSimulatorModel = SimulatorModelPort & {
  /** Each request it read, in order. */
  readonly requests: SimulatorModelRequest[];
};

/**
 * The simulator model in memory, for tests and the demo: it answers with `answer(request)`, holds
 * 0.01 USD per call and costs `usd`. No model is called.
 */
export function createFakeSimulatorModel(
  answer: (request: SimulatorModelRequest) => unknown = () => ({ ok: true }),
  usd = 0.001,
): FakeSimulatorModel {
  const requests: SimulatorModelRequest[] = [];
  return {
    provider: "fake",
    model: "fake-simulator",
    requests,
    maxUsd: () => 0.01,
    async answer(request) {
      requests.push(request);
      return { result: answer(request), usage: { usd } };
    },
  };
}
