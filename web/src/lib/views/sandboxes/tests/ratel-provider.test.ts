import assert from "node:assert/strict";
import { Writable } from "node:stream";
import { after, before, beforeEach, test } from "node:test";
import { createLogger } from "@/lib/platform/logger";
import {
  createRatelCloudClient,
  RATEL_CONSOLE_USER_AGENT,
} from "@/lib/platform/ratel-cloud/client";
import { createRatelProvider } from "../adapters/ratel-provider";
import { snapshotName } from "../domain/snapshot-name";
import {
  accountRefusedReason,
  ProviderAtCapacity,
  ProviderRefused,
  ProviderUnavailable,
  type StartVmRequest,
} from "../ports/sandbox-provider";
import {
  FAKE_UPLOAD_HOST,
  type FakeRatelCloudServer,
  fail,
  startFakeRatelCloudServer,
} from "./fake-ratel-cloud-server";

const DEPLOYMENT = "dep-ratel";
const VERSION = "0b6c1f0e-5d0a-4c55-9f4e-3d2b1a0f9e8d";
const RUN: StartVmRequest = {
  projectId: "p1",
  purpose: "run",
  ttlS: 1860,
  labels: { "ratel-run": "r1" },
  network: { inbound: "closed", outbound: { mode: "allow", allow: ["api.example.com"] } },
  keepSnapshots: false,
};

let server: FakeRatelCloudServer;
let logs = "";
before(async () => {
  server = await startFakeRatelCloudServer();
});
after(async () => {
  await server.close();
});
beforeEach(() => {
  server.requests.length = 0;
  server.violations.length = 0;
  server.vms.clear();
  server.snapshots.clear();
  server.intercept = () => undefined;
  server.pollsUntilRunning = 1;
  server.pollsUntilJobDone = 1;
  logs = "";
});

function provider(deploymentId = DEPLOYMENT) {
  const destination = new Writable({
    write(chunk, _encoding, done) {
      logs += String(chunk);
      done();
    },
  });
  const client = createRatelCloudClient({
    apiKey: server.apiKey,
    baseUrl: server.url,
    fetch: server.fetch,
    retryMs: 1,
    logger: createLogger({ level: "debug", destination }),
  });
  return createRatelProvider({ client, deploymentId, pollMs: 1, inlineMaxBytes: 16 });
}

const refusal = async (promise: Promise<unknown>) =>
  promise.then(
    () => assert.fail("no error"),
    (error: unknown) => error,
  );

test("a VM starts with the deployment, the purpose, the labels and the network, and waits for running", async () => {
  server.pollsUntilRunning = 3;
  const { vmRef } = await provider().startVm(RUN);
  const vm = server.vms.get(vmRef);
  assert.equal(vm?.state, "running");
  assert.equal(vm?.deploymentId, DEPLOYMENT);
  assert.deepEqual(vm?.labels, {
    "ratel-run": "r1",
    "ratel-project": "p1",
    "ratel-purpose": "run",
  });
  const create = server.requests.find((request) => request.endpoint === "createVm");
  assert.deepEqual(create?.json?.network, {
    inbound: "closed",
    outbound: { mode: "allow", allow: ["api.example.com"] },
  });
  assert.equal(server.requests.filter((request) => request.endpoint === "getVm").length, 3);
  assert.deepEqual(server.violations, []);
});

test("a VM that does not start is deleted, and the start fails", async () => {
  server.intercept = (request) =>
    request.endpoint === "getVm" && request.method === "GET"
      ? { status: 200, body: { vm: { ...vmOf(request.path), state: "gone" } } }
      : undefined;
  await assert.rejects(provider().startVm(RUN), ProviderUnavailable);
  assert.equal(server.vms.size, 0);
});

test("a long command runs as a job, and the adapter polls it to its end", async () => {
  const sandbox = provider();
  const { vmRef } = await sandbox.startVm(RUN);
  server.pollsUntilJobDone = 3;
  const done = await sandbox.exec(vmRef, { command: "echo long", timeoutS: 600 });
  assert.deepEqual(done, { exitCode: 0, stdout: "long\n", stderr: "", timedOut: false });
  assert.equal(server.requests.filter((request) => request.endpoint === "getJob").length, 3);
  // A time over the limit of the contract is cut to it.
  await sandbox.exec(vmRef, { command: "echo x", timeoutS: 3630 });
  const last = server.requests.filter((request) => request.endpoint === "execVm").at(-1);
  assert.equal(last?.json?.timeoutS, 3600);
  assert.deepEqual(server.violations, []);
});

test("a large file goes to the upload target, which gets no Ratel key", async () => {
  const sandbox = provider();
  const { vmRef } = await sandbox.startVm(RUN);
  const large = Buffer.alloc(100, "y");
  await sandbox.writeFile(vmRef, { path: "/home/user/bundle", body: large, size: large.length });
  assert.deepEqual(server.vms.get(vmRef)?.files.get("/home/user/bundle"), large);
  const upload = server.requests.find((request) => request.host === FAKE_UPLOAD_HOST);
  assert.ok(upload);
  assert.equal(upload.headers.authorization, undefined);
  assert.ok(!JSON.stringify(upload.headers).includes(server.apiKey));
  // Every other request went to the configured Ratel Cloud, with the key and the User-Agent.
  for (const request of server.requests.filter((r) => r.host !== FAKE_UPLOAD_HOST)) {
    assert.equal(request.host, new URL(server.url).host);
    assert.equal(request.headers.authorization, `Bearer ${server.apiKey}`);
    assert.equal(request.headers["user-agent"], RATEL_CONSOLE_USER_AGENT);
  }
  assert.deepEqual(server.violations, []);
});

test("the snapshots of other deployments and of other names are not listed", async () => {
  const mine = provider();
  const { vmRef } = await mine.startVm({ ...RUN, purpose: "prepare", keepSnapshots: true });
  await mine.saveSnapshot(vmRef, snapshotName(DEPLOYMENT, VERSION));
  await mine.saveSnapshot(vmRef, "rc-other-name");
  const theirs = provider("dep-other");
  const other = await theirs.startVm({ ...RUN, purpose: "prepare", keepSnapshots: true });
  await theirs.saveSnapshot(other.vmRef, snapshotName("dep-other", VERSION));
  assert.deepEqual(await mine.listSnapshots(), [
    { snapshotRef: snapshotName(DEPLOYMENT, VERSION), versionId: VERSION },
  ]);
  assert.deepEqual(
    (await mine.listVms({})).map((vm) => vm.vmRef),
    [vmRef],
  );
});

test("a refused quota and a service that is off are account refusals that name Ratel Cloud", async () => {
  const quota = {
    name: "vm_seconds_per_month",
    max: 100,
    used: 100,
    resetsAt: "2027-01-01T00:00:00Z",
  };
  server.intercept = () => fail("quota_exceeded", { quota, retryAfterS: 60 });
  const quotaError = await refusal(provider().startVm(RUN));
  assert.ok(quotaError instanceof ProviderRefused);
  assert.match(
    accountRefusedReason(quotaError) ?? "",
    /^Ratel Cloud refused the request: .*vm_seconds_per_month/,
  );

  server.intercept = () => fail("service_off");
  const offError = await refusal(provider().startVm(RUN));
  assert.match(
    accountRefusedReason(offError) ?? "",
    /^Ratel Cloud refused the request: its VM service is not on/,
  );
});

test("the quota of VMs at the same time is at capacity, and other errors map to the port", async () => {
  const concurrent = { name: "concurrent_vms", max: 2, used: 2, resetsAt: null };
  server.intercept = () => fail("quota_exceeded", { quota: concurrent });
  assert.ok((await refusal(provider().startVm(RUN))) instanceof ProviderAtCapacity);

  server.intercept = () => ({ status: 503, body: { message: "down" } });
  assert.ok((await refusal(provider().startVm(RUN))) instanceof ProviderUnavailable);
});

test("each refusal of Ratel Cloud has a reason that names Ratel Cloud and says no try again", async () => {
  const cases = [
    ["unauthorized", 401, /RATEL_CLOUD_API_KEY/],
    ["forbidden_scope", 403, /scope cloud:vms/],
    ["budget_exceeded", 402, /budget/],
    ["too_large", 413, /larger than/],
    ["invalid", 400, /not valid/],
  ] as const;
  for (const [code, status, words] of cases) {
    server.intercept = () => fail(code);
    const error = await refusal(provider().startVm(RUN));
    assert.ok(error instanceof ProviderRefused, code);
    assert.equal(error.status, status, code);
    const reason = accountRefusedReason(error) ?? "";
    assert.match(reason, /^Ratel Cloud refused/, code);
    assert.match(reason, words, code);
    assert.doesNotMatch(reason, /again|later|retry/i, code);
  }
});

test("the key is in no log line of the adapter and its client", async () => {
  server.intercept = () => ({ status: 503 });
  await assert.rejects(provider().startVm(RUN));
  server.intercept = () => undefined;
  const sandbox = provider();
  const { vmRef } = await sandbox.startVm(RUN);
  await sandbox.exec(vmRef, { command: "echo hi", timeoutS: 30 });
  assert.ok(!logs.includes(server.apiKey));
});

function vmOf(path: string) {
  const id = path.split("/").at(-1) ?? "";
  const vm = server.vms.get(id);
  const { files: _, polls: __, keepSnapshots: ___, ...view } = vm ?? ({} as never);
  return view;
}
