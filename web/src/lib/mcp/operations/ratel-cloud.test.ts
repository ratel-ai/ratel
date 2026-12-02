import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveConfig } from "@/config";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { dispatchOperation } from "@/lib/mcp/dispatch";
import { buildRegistry } from "@/lib/mcp/registry";
import { ratelCloudStatus } from "@/lib/views/sandboxes/ratel-cloud-status";
import {
  type RatelCloudSimulatedDeps,
  ratelCloudOperations,
  ratelCloudSimulatedOperations,
} from "./ratel-cloud";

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

const PROJECT = "11111111-1111-4111-8111-111111111111";
const ADMIN_KEY: McpAuthContext = {
  kind: "api-key",
  projectId: PROJECT,
  apiKeyId: "key-1",
  scopes: ["*"],
  organization: { id: "org-1", slug: "acme", effectivePlan: "pro" },
};

function simulated(enabled = true, keysActAsAdmin = true) {
  const saved: Array<{ projectId: string; on: boolean; by: string }> = [];
  const events: string[] = [];
  const deps: RatelCloudSimulatedDeps = {
    enabled: async () => enabled,
    keysActAsAdmin: async () => keysActAsAdmin,
    load: async () => ({
      state: "consent",
      setting: { on: false, turnedOnBy: null, turnedOnAt: null, disclosure: "D" },
      builds: false,
      simulate: false,
      message: "M",
    }),
    set: async (input) => {
      saved.push(input);
      return {
        ok: true,
        setting: {
          on: input.on,
          turnedOnBy: input.by,
          turnedOnAt: "2026-12-01T10:00:00.000Z",
          disclosure: "D",
        },
      };
    },
    trackServerEvent: (async (event: string) => {
      events.push(event);
    }) as never,
  };
  const call = (id: string, params: Record<string, unknown> = {}, auth = ADMIN_KEY) =>
    dispatchOperation(
      id,
      { projectId: PROJECT, ...params },
      {
        registry: buildRegistry(ratelCloudSimulatedOperations(deps)),
        auth,
        projectOwner: async () => ({ organizationId: "org-1" }),
      },
    );
  return { saved, events, call };
}

test("set_ratel_cloud_simulated turns the setting on and records who did it, as the console action", async () => {
  const { saved, events, call } = simulated();
  const result = await call("set_ratel_cloud_simulated", { on: true });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(saved, [{ projectId: PROJECT, on: true, by: "mcp:key:key-1" }]);
  assert.deepEqual(events, ["feature.repositories.ratel_cloud_simulated_set"]);
  const read = await call("get_ratel_cloud_simulated");
  assert.equal(read.ok, true);
});

test("set_ratel_cloud_simulated needs a project admin and the repositories flag", async () => {
  const member = { ...ADMIN_KEY, scopes: ["mcp:read", "mcp:write"] } as McpAuthContext;
  const { saved, call } = simulated();
  const refused = await call("set_ratel_cloud_simulated", { on: true }, member);
  assert.equal(refused.ok, false);
  const off = simulated(false);
  assert.equal((await off.call("set_ratel_cloud_simulated", { on: true })).ok, false);
  assert.equal((await off.call("get_ratel_cloud_simulated")).ok, false);
  assert.deepEqual([...saved, ...off.saved], []);
});

test("set_ratel_cloud_simulated refuses a full-access key where a member can make one, and lets an admin person do it", async () => {
  const { saved, call } = simulated(true, false);
  const refused = await call("set_ratel_cloud_simulated", { on: true });
  assert.deepEqual(
    { ok: refused.ok, reason: (refused as { reason?: string }).reason },
    { ok: false, reason: "not_admin" },
  );
  const admin: McpAuthContext = {
    kind: "oauth",
    externalUserId: "ext-admin",
    userId: "user-1",
    memberships: [
      {
        organizationId: "org-1",
        role: "admin",
        organization: { id: "org-1", slug: "acme", effectivePlan: "pro" },
      },
    ],
  };
  assert.equal((await call("set_ratel_cloud_simulated", { on: true }, admin)).ok, true);
  assert.equal(saved.length, 1);
});
