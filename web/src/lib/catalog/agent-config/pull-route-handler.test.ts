import assert from "node:assert/strict";
import { test } from "node:test";
import type { ApiKey } from "@/lib/platform/projects/schema";
import { type AgentConfigPullDeps, handleAgentConfigPull } from "./pull-route-handler";
import { agentConfigResponseSchema, configVersionOf, type Revision } from "./wire";

const KEY = "rtl_test-key";
const HASH = "hash-of-test-key";
const PROJECT = "project-1";
const apiKeyRow = {
  id: "key-1",
  projectId: PROJECT,
  scopes: ["*"],
  rateLimitPerMinute: null,
} as ApiKey;

const REVISIONS: Revision[] = [
  { kind: "prompt", id: "p-uuid", version: 3 },
  { kind: "model", id: "m-uuid", version: 2 },
];
const CURRENT = configVersionOf(REVISIONS);
const CONFIG = {
  prompts: [
    {
      id: "support-agent",
      name: "support-agent",
      description: "",
      text: "Hi {{customer}}.",
      variables: ["customer"],
      version: 3,
    },
  ],
  models: [
    {
      id: "support-agent",
      name: "support-agent",
      description: "",
      provider: "anthropic",
      model: "claude-opus-5-5",
      settings: { temperature: 0.2 },
      version: 2,
    },
  ],
  revisions: REVISIONS,
};

function deps(over: Partial<AgentConfigPullDeps> = {}) {
  const seen = { configReads: 0, touched: 0 };
  const value: AgentConfigPullDeps = {
    scope: "catalog:read",
    offForAll: () => false,
    enabled: async () => true,
    isDbConfigured: () => true,
    hashApiKey: (key: string) => (key === KEY ? HASH : "wrong"),
    findActiveApiKeyByHash: async (hash: string) => (hash === HASH ? apiKeyRow : null),
    touchApiKey: async () => {
      seen.touched += 1;
    },
    publishedRevisions: async () => REVISIONS,
    publishedConfig: async () => {
      seen.configReads += 1;
      return CONFIG;
    },
    ...over,
  };
  return { value, seen };
}

function req(headers: Record<string, string> = {}): Request {
  return new Request("https://cloud.ratel.sh/v1/agent-config", {
    headers: { authorization: `Bearer ${KEY}`, ...headers },
  });
}

test("200 serves the published prompts and models under a strong ETag", async () => {
  const { value, seen } = deps();
  const res = await handleAgentConfigPull(req(), value);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("etag"), CURRENT.etag);
  assert.equal(res.headers.get("cache-control"), "no-cache");
  const body = await res.json();
  assert.equal(agentConfigResponseSchema.safeParse(body).success, true);
  assert.deepEqual(body, {
    configVersion: CURRENT.hex,
    prompts: CONFIG.prompts,
    models: CONFIG.models,
  });
  assert.equal(seen.touched, 1);
});

test("304 when If-None-Match names the current version, without reading any text", async () => {
  const { value, seen } = deps();
  const res = await handleAgentConfigPull(req({ "if-none-match": CURRENT.etag }), value);
  assert.equal(res.status, 304);
  assert.equal(res.headers.get("etag"), CURRENT.etag);
  assert.equal(await res.text(), "");
  assert.equal(seen.configReads, 0);
});

test("an old ETag gets the new body", async () => {
  const { value } = deps();
  const old = configVersionOf([{ kind: "prompt", id: "p-uuid", version: 2 }]).etag;
  const res = await handleAgentConfigPull(req({ "if-none-match": old }), value);
  assert.equal(res.status, 200);
});

test("the body's version is the one of the rows it serves, when they moved after the first read", async () => {
  const moved: Revision[] = [{ kind: "prompt", id: "p-uuid", version: 4 }];
  const { value } = deps({
    publishedConfig: async () => ({ ...CONFIG, revisions: moved }),
  });
  const res = await handleAgentConfigPull(req(), value);
  const expected = configVersionOf(moved);
  assert.equal(res.headers.get("etag"), expected.etag);
  assert.equal((await res.json()).configVersion, expected.hex);
});

test("no key, a wrong key and a key without the scope are refused", async () => {
  const { value } = deps();
  const none = await handleAgentConfigPull(new Request("https://x/v1/agent-config"), value);
  assert.equal(none.status, 401);
  const wrong = await handleAgentConfigPull(
    new Request("https://x/v1/agent-config", { headers: { authorization: "Bearer nope" } }),
    value,
  );
  assert.equal(wrong.status, 401);
  const ingestOnly = deps({
    findActiveApiKeyByHash: async () => ({ ...apiKeyRow, scopes: ["ingest:traces"] }) as ApiKey,
  });
  const forbidden = await handleAgentConfigPull(req(), ingestOnly.value);
  assert.equal(forbidden.status, 403);
});

test("the switch off answers 404, for everyone or for this project", async () => {
  const offEverywhere = deps({ offForAll: () => true });
  const first = await handleAgentConfigPull(req(), offEverywhere.value);
  assert.equal(first.status, 404);
  const offHere = deps({ enabled: async () => false });
  const second = await handleAgentConfigPull(req(), offHere.value);
  assert.equal(second.status, 404);
  assert.equal(offHere.seen.configReads, 0);
  assert.deepEqual((await second.json()).error.code, "not_found");
});

test("no database answers 503", async () => {
  const { value } = deps({ isDbConfigured: () => false });
  assert.equal((await handleAgentConfigPull(req(), value)).status, 503);
});
