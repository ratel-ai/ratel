import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import {
  SIMULATOR_REQUEST,
  simulatorModelContract,
} from "@/lib/contracts/simulator-model.contract";
import { createRatelCloudClient } from "@/lib/platform/ratel-cloud/client";
import {
  type FakeRatelCloudServer,
  fail,
  startFakeRatelCloudServer,
} from "@/lib/views/sandboxes/tests/fake-ratel-cloud-server";
import { createRemoteSimulatorModel } from "./remote-simulator-model";

const SUBJECT = { organizationId: "org-1", projectId: "project-1" };

let cloud: FakeRatelCloudServer;

before(async () => {
  cloud = await startFakeRatelCloudServer();
});
after(() => cloud.close());
beforeEach(() => {
  cloud.services = { vms: true, builds: true, simulate: true };
  cloud.requests.length = 0;
  cloud.violations.length = 0;
  cloud.intercept = () => undefined;
});

function model(timeoutMs?: number) {
  const client = createRatelCloudClient({
    apiKey: cloud.apiKey,
    baseUrl: cloud.url,
    fetch: cloud.fetch,
    retryMs: 1,
  });
  return createRemoteSimulatorModel({ client, timeoutMs });
}

simulatorModelContract("ratel cloud", () => model());

test("one answer is one POST /simulate with the request, and its usage", async () => {
  const answer = await model().answer(SIMULATOR_REQUEST, SUBJECT);
  assert.deepEqual(answer, {
    result: { ok: true },
    usage: { usd: 0.002, inputTokens: 120, outputTokens: 30 },
  });
  const calls = cloud.requests.filter((request) => request.endpoint === "simulate");
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0]?.json, { ...SIMULATOR_REQUEST });
  assert.deepEqual(cloud.violations, []);
});

test("a cost over the most it can cost is the most it can cost", async () => {
  cloud.simulateAnswer = () => ({ status: 200, body: { result: 1, usage: { usd: 99 } } });
  const simulator = model();
  const { usage } = await simulator.answer(SIMULATOR_REQUEST, SUBJECT);
  assert.equal(usage.usd, simulator.maxUsd(SIMULATOR_REQUEST));
});

test("a refusal of Ratel Cloud throws with no cost and names the code", async () => {
  for (const code of ["budget_exceeded", "service_off", "quota_exceeded"] as const) {
    cloud.intercept = (request) => (request.endpoint === "simulate" ? fail(code) : undefined);
    await assert.rejects(
      model().answer(SIMULATOR_REQUEST, SUBJECT),
      (error: Error & { usd?: number; code?: string; refusal?: string }) =>
        error.usd === 0 &&
        error.code === code &&
        error.refusal === code &&
        error.message.includes("Ratel Cloud"),
    );
  }
});

test("a request Ratel Cloud finds invalid throws with no refusal: it is a failed call", async () => {
  cloud.intercept = (request) => (request.endpoint === "simulate" ? fail("invalid") : undefined);
  await assert.rejects(
    model().answer(SIMULATOR_REQUEST, SUBJECT),
    (error: Error & { code?: string; refusal?: string }) =>
      error.code === "invalid" && error.refusal === undefined,
  );
});

test("an answer that does not come within the deadline throws", async () => {
  const hangs: typeof fetch = (_input, init) =>
    new Promise((_, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
    });
  const client = createRatelCloudClient({
    apiKey: cloud.apiKey,
    baseUrl: cloud.url,
    fetch: hangs,
    retryMs: 1,
  });
  const started = Date.now();
  await assert.rejects(
    createRemoteSimulatorModel({ client, timeoutMs: 20 }).answer(SIMULATOR_REQUEST, SUBJECT),
    /Ratel Cloud/,
  );
  assert.ok(Date.now() - started < 2_000);
});

test("an example with no result goes as JSON null, never as a refused body", async () => {
  await model().answer(
    { ...SIMULATOR_REQUEST, examples: [{ args: { orderId: "A1" }, result: undefined }] },
    SUBJECT,
  );
  const call = cloud.requests.find((request) => request.endpoint === "simulate");
  assert.deepEqual(call?.json?.examples, [{ args: { orderId: "A1" }, result: null }]);
  assert.deepEqual(cloud.violations, []);
});
