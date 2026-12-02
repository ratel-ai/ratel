import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { resolveConfig } from "@/config";
import { createRatelCloudClient } from "@/lib/platform/ratel-cloud/client";
import {
  type SandboxConfig,
  sandboxDeploymentId,
} from "@/lib/views/sandboxes/adapters/provider-from-env";
import { createRatelProvider } from "@/lib/views/sandboxes/adapters/ratel-provider";
import { snapshotName } from "@/lib/views/sandboxes/domain/snapshot-name";
import {
  type FakeRatelCloudServer,
  startFakeRatelCloudServer,
} from "@/lib/views/sandboxes/tests/fake-ratel-cloud-server";
import { remoteDeploymentId, remoteVmProvider } from "./remote-vms";

/**
 * The remote VMs share the VM service of the core, under their own deployment id. The core and
 * the remote provider here are two providers on one fake VM service.
 */
const VERSION = "0b6c1f0e-5d0a-4c55-9f4e-3d2b1a0f9e8d";
const START = {
  projectId: "p1",
  purpose: "run" as const,
  ttlS: 600,
  labels: {},
  network: { inbound: "closed" as const, outbound: { mode: "deny" as const } },
  keepSnapshots: false,
};

let server: FakeRatelCloudServer;
before(async () => {
  server = await startFakeRatelCloudServer();
});
after(async () => {
  await server.close();
});

test("a remote VM and a remote snapshot are not in the lists of the core provider", async () => {
  const config = resolveConfig({ env: { SANDBOX_DEPLOYMENT_ID: "acme-prod" } });
  const core = onFakeCloud(config);
  const remote = remoteVmProvider(config, onFakeCloud);
  assert.ok(remote);

  const { vmRef } = await remote.startVm({ ...START, purpose: "prepare", keepSnapshots: true });
  // A name that the core would read as its own snapshot of VERSION.
  await remote.saveSnapshot(vmRef, snapshotName("acme-prod", VERSION));

  assert.deepEqual(await core.listVms({}), []);
  assert.deepEqual(await core.listSnapshots(), []);
  assert.deepEqual(
    (await remote.listVms({})).map((vm) => vm.vmRef),
    [vmRef],
  );
  assert.equal(server.vms.get(vmRef)?.deploymentId, "acme-prod-remote");
});

test("the remote deployment id fits in 63 characters and stays apart for each long id", () => {
  assert.equal(remoteDeploymentId("acme-prod"), "acme-prod-remote");
  const long = "a".repeat(63);
  const longToo = `${"a".repeat(62)}b`;
  for (const id of [long, longToo, "b".repeat(57)]) {
    const remote = remoteDeploymentId(id);
    assert.ok(remote.length <= 63, remote);
    assert.match(remote, /^[a-z0-9][a-z0-9-]{0,62}$/);
    assert.ok(remote.endsWith("-remote"), remote);
  }
  assert.notEqual(remoteDeploymentId(long), remoteDeploymentId(longToo));
});

/** A ratel provider of this config's deployment id on the fake VM service. */
function onFakeCloud(config: SandboxConfig) {
  const client = createRatelCloudClient({
    apiKey: server.apiKey,
    baseUrl: server.url,
    fetch: server.fetch,
    retryMs: 1,
  });
  return createRatelProvider({ client, deploymentId: sandboxDeploymentId(config), pollMs: 1 });
}
