import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveConfig } from "@/config";
import { ratelCloudStatus } from "@/lib/views/sandboxes/ratel-cloud-status";
import { ratelCloudOperations } from "./ratel-cloud";

/**
 * `get_ratel_cloud_status` gives what the console page gives. In the Cloud composition the page
 * is a 404, so the tool names no provider and no choice.
 */
test("cloud composition: get_ratel_cloud_status names no VM provider and no choice", async () => {
  const read = () =>
    ratelCloudStatus({
      config: resolveConfig({ env: { RATEL_COMPOSITION: "cloud", BOAT_API_KEY: "x" } }),
      nodeEnv: "production",
      client: () => null,
    });
  const [op] = ratelCloudOperations(read);
  assert.ok(op);
  const result = await op.execute({} as never, {} as never);
  const json = JSON.stringify(result);
  assert.doesNotMatch(json, /boat|local-docker|local docker|sandboxProvider|choices/i);
  assert.deepEqual(Object.keys((result as { data: object }).data).sort(), [
    "available",
    "message",
    "state",
  ]);
});

test("oss composition: get_ratel_cloud_status names the provider and the choices", async () => {
  const read = () =>
    ratelCloudStatus({
      config: resolveConfig({ env: { BOAT_API_KEY: "x" } }),
      nodeEnv: "production",
      client: () => null,
    });
  const [op] = ratelCloudOperations(read);
  assert.ok(op);
  const json = JSON.stringify(await op.execute({} as never, {} as never));
  assert.match(json, /"sandboxProvider":"boat"/);
  assert.match(json, /BOAT_API_KEY/);
});
