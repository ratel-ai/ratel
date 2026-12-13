import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createRemoteSimulatorModel } from "@/lib/adapters/oss/remote-simulator-model";
import { RatelCloudError, RatelCloudUnavailable } from "@/lib/contracts/cloud-remote";
import { createFakeSimulatorModel } from "@/lib/contracts/simulator-model.fake";
import { hashApiKey } from "@/lib/platform/api-keys";
import { createRatelCloudClient } from "@/lib/platform/ratel-cloud/client";
import {
  type FakeRatelCloudServer,
  startFakeRatelCloudServer,
} from "@/lib/views/sandboxes/tests/fake-ratel-cloud-server";
import { ratelCloudServices, simulatorModelOf } from "../ratel-cloud/services";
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
  assert.deepEqual(await other.json(), {
    error: "no_simulator_model",
    message: "Simulated tool answers from a model are part of Ratel Cloud.",
  });
});

/** The Ratel Cloud simulator model of the run's project, over a client that throws `error`. */
function cloudModelThatThrows(error: Error) {
  return {
    modelOf: async () =>
      createRemoteSimulatorModel({
        client: {
          call: async () => {
            throw error;
          },
        },
      }),
  };
}

test("a Ratel Cloud refusal answers its own code and a text that names Ratel Cloud", async () => {
  const cases = [
    ["budget_exceeded", 402, 429, "ratel_cloud_budget"],
    ["quota_exceeded", 429, 429, "ratel_cloud_quota"],
    ["service_off", 403, 403, "ratel_cloud_off"],
  ] as const;
  for (const [cloudCode, cloudStatus, status, code] of cases) {
    const refusal = new RatelCloudError(cloudCode, cloudStatus, "refused");
    const res = await post(
      { tool: "lookup_order", args: { orderId: "Z9" } },
      TOKEN,
      RUN,
      cloudModelThatThrows(refusal),
    );
    assert.equal(res.status, status, cloudCode);
    const body = await res.json();
    assert.equal(body.error, code, cloudCode);
    assert.match(body.message, /Ratel Cloud/, cloudCode);
  }
});

test("a real failure of the Ratel Cloud model still answers 502 model_failed", async () => {
  for (const error of [
    new RatelCloudError("invalid", 400, "bad request"),
    new RatelCloudUnavailable("down", { transient: true }),
  ]) {
    const res = await post(
      { tool: "lookup_order", args: { orderId: "Z9" } },
      TOKEN,
      RUN,
      cloudModelThatThrows(error),
    );
    assert.equal(res.status, 502, error.message);
    assert.deepEqual(await res.json(), {
      error: "model_failed",
      message: "The simulator model gave no answer.",
    });
  }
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

let cloud: FakeRatelCloudServer;
before(async () => {
  cloud = await startFakeRatelCloudServer();
});
after(() => cloud.close());

/**
 * The model of the run's project as the real wiring picks it: Ratel Cloud's services for the
 * project (`ratelCloudServices`), over the fake Ratel Cloud. Each call gets a new client, so no
 * account read is kept from another test.
 */
function viaRatelCloud(over: { consent?: boolean; key?: boolean } = {}) {
  return {
    modelOf: async (projectId: string) =>
      simulatorModelOf(
        await ratelCloudServices(projectId, {
          composition: "oss",
          editionBuilder: false,
          client:
            over.key === false
              ? null
              : createRatelCloudClient({
                  apiKey: cloud.apiKey,
                  baseUrl: cloud.url,
                  fetch: cloud.fetch,
                  retryMs: 1,
                }),
          consent: {
            get: async () => ({
              on: over.consent ?? true,
              turnedOnBy: "ada@example.com",
              turnedOnAt: new Date(),
            }),
            set: async () => {
              throw new Error("not in this test");
            },
          },
          packRepository: async (tarball) => ({ tarball, notes: [] }),
          wanted: async () => true,
          accountTtlMs: 0,
        }),
      ),
  };
}

async function simulateWithCloud(
  services: FakeRatelCloudServer["services"],
  intercept: FakeRatelCloudServer["intercept"],
  over: { consent?: boolean; key?: boolean } = {},
  args: unknown = { orderId: "Z9" },
) {
  cloud.services = services;
  cloud.intercept = intercept;
  try {
    const res = await post({ tool: "lookup_order", args }, TOKEN, RUN, viaRatelCloud(over));
    return { status: res.status, body: await res.json() };
  } finally {
    cloud.intercept = () => undefined;
  }
}

const ALL_ON = { vms: true, builds: true, simulate: true };
const SIMULATE_OFF = { vms: true, builds: true, simulate: false };
const refusedKey: FakeRatelCloudServer["intercept"] = (request) =>
  request.endpoint === "getAccount"
    ? { status: 401, body: { error: { code: "unauthorized", message: "no" } } }
    : undefined;
const cloudDown: FakeRatelCloudServer["intercept"] = (request) =>
  request.endpoint === "getAccount" ? { status: 503 } : undefined;

test("with Ratel Cloud on for the project, a Cloud that simulates answers 200 with source model", async () => {
  const { status, body } = await simulateWithCloud(ALL_ON, () => undefined);
  assert.equal(status, 200);
  assert.equal(body.source, "model");
});

test("with Ratel Cloud on for the project and simulate off in Cloud, a call answers 403 ratel_cloud_off", async () => {
  const { status, body } = await simulateWithCloud(SIMULATE_OFF, () => undefined);
  assert.equal(status, 403);
  assert.deepEqual(body, {
    error: "ratel_cloud_off",
    message: "Ratel Cloud does not simulate tool calls for this organization now.",
  });
});

test("with Ratel Cloud on for the project and a key that Cloud refuses, a call answers 403 ratel_cloud_off", async () => {
  const { status, body } = await simulateWithCloud(ALL_ON, refusedKey);
  assert.equal(status, 403);
  assert.equal(body.error, "ratel_cloud_off");
  assert.match(body.message, /Ratel Cloud refused RATEL_CLOUD_API_KEY \(unauthorized\)/);
});

test("with Ratel Cloud on for the project and a Cloud that does not answer, a call answers 503 ratel_cloud_unavailable", async () => {
  const { status, body } = await simulateWithCloud(ALL_ON, cloudDown);
  assert.equal(status, 503);
  assert.equal(body.error, "ratel_cloud_unavailable");
  assert.match(body.message, /Ratel Cloud did not answer/);
});

test("an exact recorded call still answers 200 when Ratel Cloud does not simulate, refuses or is down", async () => {
  for (const [services, intercept] of [
    [SIMULATE_OFF, () => undefined],
    [ALL_ON, refusedKey],
    [ALL_ON, cloudDown],
  ] as const) {
    const { status, body } = await simulateWithCloud(services, intercept, {}, { orderId: "A1" });
    assert.equal(status, 200);
    assert.equal(body.source, "recorded");
  }
});

test("with no key or with the project setting off, a call still answers 501 no_simulator_model", async () => {
  for (const over of [{ key: false }, { consent: false }]) {
    const { status, body } = await simulateWithCloud(ALL_ON, () => undefined, over);
    assert.equal(status, 501, JSON.stringify(over));
    assert.equal(body.error, "no_simulator_model");
  }
});
