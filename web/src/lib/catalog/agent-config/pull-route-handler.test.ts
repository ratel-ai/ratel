import assert from "node:assert/strict";
import { test } from "node:test";
import type { ApiKey } from "@/lib/platform/projects/schema";
import {
  type AgentConfigPullDeps,
  type ConfigRead,
  handleAgentConfigPull,
  type RunTokenConfig,
} from "./pull-route-handler";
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
    livePlaybook: async () => null,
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

test("no database answers 503", async () => {
  const { value } = deps({ isDbConfigured: () => false });
  assert.equal((await handleAgentConfigPull(req(), value)).status, 503);
});

/* — Sandbox run tokens (#810) ——————————————————————————————————————————————————— */

const RUN_TOKEN = "rtl_run_abc";
const RUN_HASH = "hash-of-run-token";

function runDeps(
  pins: Record<string, string> = {},
  pinned: RunTokenConfig["pinned"] = async () => ({ ok: true, prompts: [] }),
) {
  const reads: ConfigRead[] = [];
  const { value, seen } = deps({
    hashApiKey: (key: string) => (key === RUN_TOKEN ? RUN_HASH : key === KEY ? HASH : "wrong"),
    runToken: {
      find: async (hash) =>
        hash === RUN_HASH ? { runId: "run-1", projectId: PROJECT, promptPins: pins } : null,
      pinned,
      record: async (read) => {
        reads.push(read);
      },
    },
  });
  return { value, seen, reads };
}

function runReq(headers: Record<string, string> = {}): Request {
  return new Request("https://cloud.ratel.sh/v1/agent-config", {
    headers: { authorization: `Bearer ${RUN_TOKEN}`, ...headers },
  });
}

test("a run token reads its project's published config and the read is recorded on the run", async () => {
  const { value, reads } = runDeps();
  const res = await handleAgentConfigPull(runReq(), value);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.prompts[0].text, "Hi {{customer}}.");
  assert.deepEqual(reads, [
    {
      runId: "run-1",
      projectId: PROJECT,
      ok: true,
      reason: null,
      prompts: [{ name: "support-agent", version: 3, versionId: null, pinned: false }],
    },
  ]);
});

test("a run token with a pin gets the pinned prompt version, never the live one", async () => {
  const { value, reads } = runDeps({ "support-agent": "ver-cand" }, async (_projectId, pins) => {
    assert.deepEqual(pins, { "support-agent": "ver-cand" });
    return {
      ok: true,
      prompts: [
        {
          versionId: "ver-cand",
          prompt: {
            id: "support-agent",
            name: "support-agent",
            description: "",
            text: "Hello {{customer}}, be brief.",
            variables: ["customer"],
            version: 3,
          },
        },
      ],
    };
  });
  const res = await handleAgentConfigPull(runReq(), value);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.prompts.length, 1);
  assert.equal(body.prompts[0].text, "Hello {{customer}}, be brief.");
  // Another ETag than the live config's: a client never keeps the live text for a pinned run.
  assert.notEqual(res.headers.get("etag"), CURRENT.etag);
  assert.deepEqual(reads[0]?.prompts, [
    { name: "support-agent", version: 3, versionId: "ver-cand", pinned: true },
  ]);
});

test("a pin that does not resolve is refused and recorded as a failed read", async () => {
  const { value, reads } = runDeps({ "support-agent": "gone" }, async () => ({
    ok: false,
    missing: ["support-agent"],
  }));
  const res = await handleAgentConfigPull(runReq(), value);
  assert.equal(res.status, 409);
  assert.equal(reads[0]?.ok, false);
  assert.match(reads[0]?.reason ?? "", /support-agent/);
});

test("a run token that is not live, and any token on a route without run tokens, is refused", async () => {
  const { value } = runDeps();
  const ended = await handleAgentConfigPull(
    new Request("https://x/v1/agent-config", { headers: { authorization: "Bearer rtl_run_old" } }),
    value,
  );
  assert.equal(ended.status, 401);
  // Without the run-token lookup (every other bearer route), the token is not a key.
  const { value: plain } = deps({
    hashApiKey: (key: string) => (key === RUN_TOKEN ? RUN_HASH : "wrong"),
  });
  assert.equal((await handleAgentConfigPull(runReq(), plain)).status, 401);
});

test("a run token reads only its own run's project", async () => {
  const asked: string[] = [];
  const { value } = runDeps();
  value.publishedConfig = async (projectId) => {
    asked.push(projectId);
    return CONFIG;
  };
  await handleAgentConfigPull(runReq(), value);
  assert.deepEqual(asked, [PROJECT]);
});

/* — The approved playbook (ADR-0039) ———————————————————————————————————————————— */

const PLAYBOOK = { id: "s-uuid", playbook: { version: 2, text: "## Playbook\n\n- Be brief.\n" } };

test("an approved playbook is in the body and in the ETag", async () => {
  const { value, seen } = deps({ livePlaybook: async () => PLAYBOOK });
  const res = await handleAgentConfigPull(req({ "if-none-match": CURRENT.etag }), value);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(agentConfigResponseSchema.safeParse(body).success, true);
  assert.deepEqual(body.playbook, PLAYBOOK.playbook);
  const etag = res.headers.get("etag") ?? "";
  assert.notEqual(etag, CURRENT.etag);
  const reads = seen.configReads;
  assert.equal((await handleAgentConfigPull(req({ "if-none-match": etag }), value)).status, 304);
  assert.equal(seen.configReads, reads);
});

test("a sandbox run gets the live playbook, but not with a pinned prompt", async () => {
  const bodyWith = async (pins: Record<string, string>) => {
    const { value } = runDeps(pins);
    value.livePlaybook = async () => PLAYBOOK;
    return (await handleAgentConfigPull(runReq(), value)).json();
  };
  assert.deepEqual((await bodyWith({})).playbook, PLAYBOOK.playbook);
  assert.equal("playbook" in (await bodyWith({ "support-agent": "ver-cand" })), false);
});
