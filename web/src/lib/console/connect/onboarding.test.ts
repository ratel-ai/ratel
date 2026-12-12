import assert from "node:assert/strict";
import { test } from "node:test";
import { setupPrompt } from "@/lib/views/sandboxes/setup-prompt";
import { CONNECT_CODE_PATTERN } from "./codes";
import { type ConnectConsoleDeps, mintConnectCode } from "./console";
import { connectCodeRefreshIn, liveConnectCode, onboardingTracesTarget } from "./onboarding";
import type { ConnectGrant, NewConnectGrant } from "./schema";

const NOW = new Date("2026-12-10T12:00:00Z");
const PROJECT = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Shop agent",
  organizationId: "22222222-2222-4222-8222-222222222222",
};
// The key the "is ready" step holds for its own reveal row.
const API_KEY = "rtl_pub_c2VjcmV0LWtleS1ub3QtZm9yLXRoZS1wcm9tcHQ";

function deps(enabled: boolean): ConnectConsoleDeps {
  return {
    now: () => NOW,
    findScope: async () => ({ project: PROJECT, userId: "u1" }),
    currentUserId: async () => "u1",
    actingAs: async () => null,
    enabledFor: async () => enabled,
    keyCreationRefusal: async () => null,
    insert: async (input: NewConnectGrant) => ({ ...(input as ConnectGrant), id: "g1" }),
    findPendingDevice: async () => null,
    decideDevice: async () => null,
  };
}

const ready = {
  id: PROJECT.id,
  name: PROJECT.name,
  slug: "shop-agent",
  apiKey: API_KEY,
  ratelUrl: "http://localhost:3000",
  ingestUrl: "http://localhost:3000/api/v1/traces",
  captureContent: false,
};

test("with agentConnect on, the minted code is in the prompt and the key is not", async () => {
  const minted = await mintConnectCode(PROJECT.id, deps(true));
  assert.ok(minted.ok);
  const code = liveConnectCode(minted, NOW.getTime());
  assert.ok(code && CONNECT_CODE_PATTERN.test(code));

  const prompt = setupPrompt(onboardingTracesTarget({ ...ready, connectCode: code }));
  assert.ok(
    prompt.includes(`npx @ratel-ai/cli connect --code ${code} --url http://localhost:3000`),
  );
  assert.ok(prompt.includes(`curl -fsSL http://localhost:3000/init.sh | sh -s -- ${code}`));
  assert.ok(!prompt.includes(API_KEY), "the key is not in the prompt");
  assert.ok(!prompt.includes(API_KEY.slice(8, 24)), "nor a part of it");
  assert.doesNotMatch(prompt, /rtl_(pub|sec)_/);
});

test("with agentConnect off, no code and the prompt stays as it was", async () => {
  const minted = await mintConnectCode(PROJECT.id, deps(false));
  assert.equal(minted.ok, false);
  const code = liveConnectCode(minted, NOW.getTime());
  assert.equal(code, undefined);

  const prompt = setupPrompt(onboardingTracesTarget({ ...ready, connectCode: code }));
  assert.equal(prompt, setupPrompt(onboardingTracesTarget(ready)));
  assert.ok(!prompt.includes("ratel-ai/cli connect"));
  assert.ok(!prompt.includes(API_KEY));
});

test("the target names the project, its service and its endpoint", () => {
  const target = onboardingTracesTarget({ ...ready, captureContent: true });
  assert.deepEqual(target, {
    variant: "traces",
    projectName: PROJECT.name,
    projectId: PROJECT.id,
    ratelUrl: "http://localhost:3000",
    serviceName: "shop-agent",
    endpoint: "http://localhost:3000/api/v1/traces",
    captureContent: true,
  });
});

test("a code close to its expiry is not handed out, and a fresh one is due", () => {
  const minted = { ok: true as const, code: "RC-7K3M9QX2", expiresAt: "2026-12-10T12:15:00Z" };
  const at = (iso: string) => new Date(iso).getTime();
  assert.equal(liveConnectCode(minted, at("2026-12-10T12:13:59Z")), "RC-7K3M9QX2");
  assert.equal(liveConnectCode(minted, at("2026-12-10T12:14:00Z")), undefined);
  assert.equal(liveConnectCode(null, at("2026-12-10T12:00:00Z")), undefined);
  assert.equal(connectCodeRefreshIn(minted, at("2026-12-10T12:00:00Z")), 14 * 60_000);
  assert.equal(connectCodeRefreshIn(minted, at("2026-12-10T12:20:00Z")), 0);
});
