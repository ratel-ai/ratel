import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { createRatelCloudClient } from "@/lib/platform/ratel-cloud/client";
import {
  type FakeRatelCloudServer,
  startFakeRatelCloudServer,
} from "@/lib/views/sandboxes/tests/fake-ratel-cloud-server";
import type { ConsentStore, RatelCloudConsent } from "./consent";
import { type RatelCloudServicesDeps, ratelCloudServices } from "./services";

const PROJECT = "11111111-1111-4111-8111-111111111111";

let cloud: FakeRatelCloudServer;
let consent: RatelCloudConsent;
let consentReads: number;

before(async () => {
  cloud = await startFakeRatelCloudServer();
});
after(() => cloud.close());
beforeEach(() => {
  cloud.services = { vms: true, builds: true, simulate: true };
  cloud.requests.length = 0;
  consent = { on: false, turnedOnBy: null, turnedOnAt: null };
  consentReads = 0;
});

const store: ConsentStore = {
  async get() {
    consentReads += 1;
    return consent;
  },
  async set() {
    throw new Error("not in this test");
  },
};

function deps(over: Partial<RatelCloudServicesDeps> = {}): RatelCloudServicesDeps {
  return {
    composition: "oss",
    editionBuilder: false,
    client: createRatelCloudClient({
      apiKey: cloud.apiKey,
      baseUrl: cloud.url,
      fetch: cloud.fetch,
      retryMs: 1,
    }),
    consent: store,
    packRepository: async (tarball) => ({ tarball, notes: [] }),
    wanted: async () => true,
    accountTtlMs: 0,
    ...over,
  };
}

test("with no RATEL_CLOUD_API_KEY: no builder, no simulator model, and no request leaves the install", async () => {
  const services = await ratelCloudServices(PROJECT, deps({ client: null }));
  assert.equal(services.state, "none");
  assert.equal(services.builder, null);
  assert.equal(services.simulator, null);
  assert.equal(consentReads, 0);
  assert.deepEqual(cloud.requests, []);
});

test("with the key and the project setting off: no builder, no simulator model, and no request", async () => {
  const services = await ratelCloudServices(PROJECT, deps());
  assert.equal(services.state, "consent");
  assert.equal(services.builder, null);
  assert.equal(services.simulator, null);
  assert.deepEqual(cloud.requests, []);
});

test("with the key and the setting on, each service that GET /account says is on", async () => {
  consent = { on: true, turnedOnBy: "ada@example.com", turnedOnAt: new Date() };
  const both = await ratelCloudServices(PROJECT, deps());
  assert.equal(both.state, "on");
  assert.ok(both.builder);
  assert.deepEqual(both.builder.uses, { vm: false, pushKey: false });
  assert.equal(both.simulator?.provider, "ratel-cloud");
  assert.deepEqual(
    cloud.requests.map((request) => request.endpoint),
    ["getAccount"],
  );

  cloud.services = { vms: true, builds: false, simulate: true };
  const simulateOnly = await ratelCloudServices(PROJECT, deps());
  assert.equal(simulateOnly.builder, null);
  assert.ok(simulateOnly.simulator);
  assert.match(simulateOnly.message, /does not build/);
});

test("an account that cannot be read gives no service", async () => {
  consent = { on: true, turnedOnBy: "ada@example.com", turnedOnAt: new Date() };
  cloud.intercept = (request) =>
    request.endpoint === "getAccount"
      ? { status: 401, body: { error: { code: "unauthorized", message: "no" } } }
      : undefined;
  try {
    const services = await ratelCloudServices(PROJECT, deps());
    assert.equal(services.state, "on");
    assert.equal(services.builder, null);
    assert.equal(services.simulator, null);
    assert.match(services.message, /unauthorized/);
  } finally {
    cloud.intercept = () => undefined;
  }
});

test("while Cloud does not answer, GET /account is read once in 15 seconds", async () => {
  consent = { on: true, turnedOnBy: "ada@example.com", turnedOnAt: new Date() };
  cloud.intercept = (request) => (request.endpoint === "getAccount" ? { status: 503 } : undefined);
  try {
    const shared = deps();
    for (let i = 0; i < 3; i++) {
      const services = await ratelCloudServices(PROJECT, shared);
      assert.equal(services.simulator, null);
      assert.match(services.message, /did not answer/);
    }
    // One read of three tries (a 503 goes again), not one read for each call.
    assert.equal(cloud.requests.filter((request) => request.endpoint === "getAccount").length, 3);
  } finally {
    cloud.intercept = () => undefined;
  }
});

test("the Cloud composition and an edition builder never use Ratel Cloud's services", async () => {
  consent = { on: true, turnedOnBy: "ada@example.com", turnedOnAt: new Date() };
  for (const over of [{ composition: "cloud" as const }, { editionBuilder: true }]) {
    const services = await ratelCloudServices(PROJECT, deps(over));
    assert.equal(services.state, "none");
    assert.equal(services.builder, null);
  }
  assert.deepEqual(cloud.requests, []);
});
