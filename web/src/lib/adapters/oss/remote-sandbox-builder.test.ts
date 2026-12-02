import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { gunzipSync } from "node:zlib";
import type { CloudRemoteErrorCode } from "@/lib/contracts/cloud-remote";
import {
  BUILD_REQUEST,
  fakeBuildTools,
  sandboxBuilderContract,
} from "@/lib/contracts/sandbox-builder.contract";
import { createRatelCloudClient } from "@/lib/platform/ratel-cloud/client";
import { packRepository } from "@/lib/views/repositories/ratel-cloud/pack";
import {
  FAKE_BUNDLE,
  type FakeRatelCloudServer,
  fail,
  startFakeRatelCloudServer,
} from "@/lib/views/sandboxes/tests/fake-ratel-cloud-server";
import { tarGz } from "@/lib/views/sandboxes/tests/support";
import {
  createRemoteSandboxBuilder,
  type RemoteSandboxBuilderDeps,
} from "./remote-sandbox-builder";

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
  cloud.pollsUntilBuilt = 2;
  cloud.buildOutcome = { ...cloud.buildOutcome, state: "succeeded", reason: undefined };
});

function builder(more: Partial<RemoteSandboxBuilderDeps> = {}) {
  const client = createRatelCloudClient({
    apiKey: cloud.apiKey,
    baseUrl: cloud.url,
    fetch: cloud.fetch,
    retryMs: 1,
  });
  return createRemoteSandboxBuilder({
    client,
    packRepository,
    pollMs: 1,
    ...more,
  });
}

const endpoints = () =>
  cloud.requests.map((request) => request.endpoint ?? request.path.split("/")[1]);

sandboxBuilderContract("ratel cloud", () => builder());

test("a build uploads, starts, polls, downloads the bundle and pushes it in the process of the core", async () => {
  const tools = fakeBuildTools();
  const result = await builder().build(BUILD_REQUEST, tools);
  assert.equal(result.status, "succeeded", result.log);
  assert.equal(result.spendUsd, 1.25);
  assert.deepEqual(result.toolNotes, [
    { name: "lookup_order", source: "generated", notes: "Answers from examples." },
  ]);
  assert.match(result.log, /fake builder: built/);
  assert.deepEqual(endpoints(), [
    "createBuild",
    "upload",
    "upload",
    "startBuild",
    "getBuild",
    "getBuild",
    "download",
    "cancelBuild",
  ]);
  assert.equal(tools.pushed.length, 1);
  assert.deepEqual(tools.pushed[0]?.config, { name: "support" });
  assert.deepEqual(tools.pushed[0]?.bytes, FAKE_BUNDLE);
  assert.equal(tools.pushKeys, 0);
  assert.deepEqual(tools.started, []);
  const start = cloud.requests.find((request) => request.endpoint === "startBuild");
  assert.deepEqual(start?.json?.agent, BUILD_REQUEST.agent);
  assert.equal(start?.json?.commitSha, BUILD_REQUEST.commitSha);
  assert.ok(
    !JSON.stringify(start?.json).includes(BUILD_REQUEST.ratelApiUrl),
    "Cloud never calls back",
  );
  const cases = cloud.requests.filter((request) => request.host.startsWith("uploads"))[1];
  assert.deepEqual(JSON.parse(String(cases?.body)), BUILD_REQUEST.cases);
  assert.deepEqual(cloud.violations, []);
});

test("a file that matches a secret pattern of the detection is not uploaded, and the log says so", async () => {
  const tools = fakeBuildTools();
  tools.readRepository = async () =>
    tarGz([
      { name: "r-1/agents/support/src/agent.ts", body: "export {};\n" },
      { name: "r-1/.env", body: "OPENAI_API_KEY=sk-live-do-not-send\n" },
      { name: "r-1/agents/support/id_rsa", body: "key" },
    ]);
  const result = await builder().build(BUILD_REQUEST, tools);
  const upload = cloud.requests.find((request) => request.host.startsWith("uploads"));
  const sent = gunzipSync(upload?.body ?? Buffer.alloc(0)).toString("latin1");
  assert.ok(sent.includes("agents/support/src/agent.ts"));
  assert.ok(!sent.includes("sk-live-do-not-send"));
  assert.ok(!sent.includes("id_rsa"));
  assert.match(result.log, /2 files that can hold a secret were not sent to Ratel Cloud/);
});

const REFUSALS: Array<[CloudRemoteErrorCode, string, string | undefined]> = [
  ["budget_exceeded", "over_budget", undefined],
  ["service_off", "failed", "service_off"],
  ["quota_exceeded", "failed", "quota_exceeded"],
  ["forbidden_scope", "failed", undefined],
];

for (const [code, status, refused] of REFUSALS) {
  test(`a start refused with ${code} ends ${status}, with a reason that names Ratel Cloud and the code`, async () => {
    cloud.intercept = (request) => (request.endpoint === "startBuild" ? fail(code) : undefined);
    const result = await builder().build(BUILD_REQUEST, fakeBuildTools());
    assert.equal(result.status, status);
    assert.equal(result.refused, refused);
    assert.equal(result.spendUsd, 0);
    assert.match(result.reason ?? "", new RegExp(`Ratel Cloud .*\\(${code}\\)`));
    assert.ok(endpoints().includes("cancelBuild"), "the build is deleted on Cloud");
  });
}

test("a build that Cloud ended failed keeps its reason and log", async () => {
  cloud.buildOutcome = {
    ...cloud.buildOutcome,
    state: "failed",
    reason: "The builder ended with an error.",
  };
  const tools = fakeBuildTools();
  const result = await builder().build(BUILD_REQUEST, tools);
  assert.equal(result.status, "failed");
  assert.match(result.reason ?? "", /The builder ended with an error/);
  assert.equal(tools.pushed.length, 0);
});

test("a build that the core no longer wants is canceled and deleted on Cloud", async () => {
  cloud.pollsUntilBuilt = 1_000;
  let polls = 0;
  const result = await builder({ wanted: async () => ++polls < 3 }).build(
    BUILD_REQUEST,
    fakeBuildTools(),
  );
  assert.equal(result.status, "failed");
  assert.match(result.reason ?? "", /canceled/);
  const build = [...cloud.builds.values()].at(-1);
  assert.equal(build?.state, "canceled");
  assert.equal(build?.purged, true);
});

test("a build past its time limit is canceled on Cloud and ends timed_out", async () => {
  cloud.pollsUntilBuilt = 1_000;
  let now = 0;
  const result = await builder({
    now: () => now,
    sleep: async () => {
      now += 60_000;
    },
  }).build(BUILD_REQUEST, fakeBuildTools());
  assert.equal(result.status, "timed_out");
  assert.equal([...cloud.builds.values()].at(-1)?.state, "canceled");
});

test("a build that died locally (the push failed) is deleted on Cloud", async () => {
  const tools = fakeBuildTools();
  tools.pushVersion = async () => {
    throw new Error("The version limit of today is reached.");
  };
  const result = await builder().build(BUILD_REQUEST, tools);
  assert.equal(result.status, "failed");
  assert.match(result.reason ?? "", /version limit/);
  assert.equal([...cloud.builds.values()].at(-1)?.purged, true);
});

test("an agent at the root of a repository over the upload cap fails too_large, and no request leaves the install", async () => {
  const tools = fakeBuildTools();
  tools.readRepository = async () =>
    tarGz([
      { name: "r-1/main.py", body: "from src.tools import lookup\n" },
      { name: "r-1/src/tools.py", body: "def lookup(): pass\n" },
    ]);
  const request = {
    ...BUILD_REQUEST,
    agent: { ...BUILD_REQUEST.agent, folder: "", entryPoint: "main.py" },
  };
  const result = await builder({
    packRepository: (tarball, agent) => packRepository(tarball, agent, 1),
  }).build(request, tools);
  assert.equal(result.status, "failed");
  assert.match(result.reason ?? "", /larger than Ratel Cloud takes/);
  assert.match(result.reason ?? "", /agent is at the root of the repository/);
  assert.match(result.log, /nothing was sent to Ratel Cloud/);
  assert.deepEqual(cloud.requests, []);
});

test("without the in-process push of the core, no request leaves the install", async () => {
  const tools = fakeBuildTools();
  tools.pushVersion = undefined;
  const result = await builder().build(BUILD_REQUEST, tools);
  assert.equal(result.status, "failed");
  assert.deepEqual(cloud.requests, []);
});
