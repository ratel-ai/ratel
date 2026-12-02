import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakeSimulatorModel } from "@/lib/contracts/simulator-model.fake";
import { hashApiKey } from "@/lib/platform/api-keys";
import { handleSimulate, MAX_BODY_BYTES, type SimulateApiDeps } from "./api";
import { fakeSimulateDeps, inMemorySimulatorStore } from "./fakes";

const RUN = "00000000-0000-4000-8000-0000000000c1";
const OTHER_RUN = "00000000-0000-4000-8000-0000000000c2";
const PROJECT = "00000000-0000-4000-8000-0000000000b1";
const TOKEN = "rtl_run_the-token-of-this-run-000000000000";

function deps(over: Partial<SimulateApiDeps> = {}): SimulateApiDeps {
  return {
    offForAll: () => false,
    enabled: async () => true,
    runOfToken: async (hash) =>
      hash === hashApiKey(TOKEN) ? { id: RUN, projectId: PROJECT } : null,
    organizationOf: async () => "00000000-0000-4000-8000-0000000000a1",
    simulate: fakeSimulateDeps({
      store: inMemorySimulatorStore(
        [
          {
            id: "sim-1",
            projectId: PROJECT,
            codeAgentId: "agent-1",
            toolName: "lookup_order",
            schema: null,
            description: null,
            notes: null,
            source: "recorded",
          },
        ],
        { "sim-1": [{ args: { orderId: "A1" }, result: { status: "shipped" } }] },
      ),
      model: createFakeSimulatorModel(() => ({ status: "generated" })),
    }),
    ...over,
  };
}

function post(body: unknown, token: string | null = TOKEN, runId = RUN, over = {}) {
  const req = new Request(`https://ratel.test/api/v1/sandbox-runs/${runId}/simulate`, {
    method: "POST",
    headers: token ? { authorization: `Bearer ${token}` } : {},
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return handleSimulate(req, runId, deps(over));
}

test("an exact recorded call answers 200 with its result and source recorded", async () => {
  const res = await post({ tool: "lookup_order", args: { orderId: "A1" } });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    result: { status: "shipped" },
    source: "recorded",
    simulator: "recorded",
  });
});

test("other args get the model's answer with source model", async () => {
  const res = await post({ tool: "lookup_order", args: { orderId: "Z9" } });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    result: { status: "generated" },
    source: "model",
    simulator: "recorded",
  });
});

test("a missing, wrong or other run's token is refused with 401", async () => {
  for (const [token, runId] of [
    [null, RUN],
    ["rtl_run_wrong", RUN],
    [TOKEN, OTHER_RUN],
  ] as const) {
    const res = await post({ tool: "lookup_order", args: {} }, token, runId);
    assert.equal(res.status, 401, `${token} ${runId}`);
    assert.equal((await res.json()).error, "unauthorized");
  }
});

test("over the daily budget the route answers 429 simulator_budget", async () => {
  const simulate = fakeSimulateDeps({ budgetUsd: 0 });
  const res = await post({ tool: "lookup_order", args: { orderId: "Z9" } }, TOKEN, RUN, {
    simulate,
  });
  assert.equal(res.status, 429);
  assert.equal((await res.json()).error, "simulator_budget");
});

test("without a simulator model an exact match answers 200, other args 501 no_simulator_model", async () => {
  const simulate = { ...deps().simulate, model: null };
  const exact = await post({ tool: "lookup_order", args: { orderId: "A1" } }, TOKEN, RUN, {
    simulate,
  });
  assert.equal(exact.status, 200);
  assert.equal((await exact.json()).source, "recorded");
  const other = await post({ tool: "lookup_order", args: { orderId: "Z9" } }, TOKEN, RUN, {
    simulate,
  });
  assert.equal(other.status, 501);
  assert.equal((await other.json()).error, "no_simulator_model");
});

test("with the flag off the route answers 404, for all and for the run's project", async () => {
  const off = await post({ tool: "lookup_order", args: {} }, TOKEN, RUN, { offForAll: () => true });
  assert.equal(off.status, 404);
  const project = await post({ tool: "lookup_order", args: {} }, TOKEN, RUN, {
    enabled: async () => false,
  });
  assert.equal(project.status, 404);
});

test("a body that is not {tool, args} answers 400, a too large one 413", async () => {
  assert.equal((await post("not json")).status, 400);
  assert.equal((await post({ args: {} })).status, 400);
  const large = { tool: "t", args: { text: "x".repeat(MAX_BODY_BYTES) } };
  assert.equal((await post(large)).status, 413);
});

test("the simulator model of the run's project answers in place of the deployment's", async () => {
  const asked: string[] = [];
  const res = await post({ tool: "lookup_order", args: { orderId: "Z9" } }, TOKEN, RUN, {
    modelOf: async (projectId: string) => {
      asked.push(projectId);
      return createFakeSimulatorModel(() => ({ from: "project" }));
    },
  });
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).result, { from: "project" });
  assert.deepEqual(asked, [PROJECT]);

  const none = await post({ tool: "lookup_order", args: { orderId: "Z9" } }, TOKEN, RUN, {
    modelOf: async () => null,
  });
  assert.equal(none.status, 501);
});
