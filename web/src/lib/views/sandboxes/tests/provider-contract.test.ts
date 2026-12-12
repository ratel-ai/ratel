import assert from "node:assert/strict";
import { after, before } from "node:test";
import { getConfig } from "@/config";
import { createRatelCloudClient } from "@/lib/platform/ratel-cloud/client";
import { createBoatProvider } from "../adapters/boat-provider";
import { sandboxDeploymentId, sandboxProvider } from "../adapters/provider-from-env";
import { createRatelProvider } from "../adapters/ratel-provider";
import type { SandboxProvider } from "../ports/sandbox-provider";
import { type FakeBoatServer, startFakeBoatServer } from "./fake-boat-server";
import { createFakeProvider } from "./fake-provider";
import { type FakeRatelCloudServer, startFakeRatelCloudServer } from "./fake-ratel-cloud-server";
import { contract } from "./provider-contract";

contract("fake", "test-deployment", () => createFakeProvider(), {});

let server: FakeBoatServer | undefined;
before(async () => {
  server = await startFakeBoatServer();
});
after(async () => {
  await server?.close();
});
contract(
  "adapter on a fake server",
  "contract",
  () =>
    createBoatProvider({
      apiKey: "k",
      baseUrl: server?.url,
      deploymentId: "contract",
      pollMs: 1,
      inlineMaxBytes: 64,
    }),
  {},
);

// The ratel adapter on a fake Ratel Cloud that checks each request and answer with the contract.
let cloud: FakeRatelCloudServer | undefined;
before(async () => {
  cloud = await startFakeRatelCloudServer();
});
after(async () => {
  assert.deepEqual(cloud?.violations, []);
  await cloud?.close();
});
contract(
  "ratel adapter on a fake Ratel Cloud",
  "contract-ratel",
  () =>
    createRatelProvider({
      client: createRatelCloudClient({
        apiKey: cloud?.apiKey ?? "",
        baseUrl: cloud?.url ?? "",
        fetch: cloud?.fetch,
        retryMs: 1,
      }),
      deploymentId: "contract-ratel",
      pollMs: 1,
      inlineMaxBytes: 64,
    }),
  {},
);

// The real provider, when this process is set up for it. It costs a few cents.
const real = sandboxProvider(getConfig());
contract("real", sandboxDeploymentId(getConfig()), () => real as SandboxProvider, {
  skip: real ? false : "the provider is not set up",
  timeout: 600_000,
});
