import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { resolveConfig } from "@/config";
import { createFakeProviderRouting } from "@/lib/contracts/provider-routing.fake";
import { setModelCallSink } from "@/lib/platform/model-call";
import { anthropicClient } from "@/lib/readings/anthropic/client";
import { resolveDecisionEngine } from "@/lib/readings/decisions/engine";
import { models } from "@/lib/readings/models";
import { providersFor, providersForProject } from "./provider-routing";

const ORG_EU = "00000000-0000-4000-8000-0000000000e1";
const ORG_US = "00000000-0000-4000-8000-0000000000a5";
const PROJECT_EU = "00000000-0000-4000-8000-0000000000b1";

/** One deployment that has every provider: the routing picks per organization. */
const CONFIG = resolveConfig({
  env: {
    ANTHROPIC_API_KEY: "sk-ant-must-not-reach-bedrock",
    OPENAI_API_KEY: "sk-openai",
    TYPESAFE_API_KEY: "ts-1",
  },
});

const routing = () =>
  createFakeProviderRouting({
    [ORG_EU]: { decisions: "typesafe", claude: "bedrock" },
    [ORG_US]: { decisions: "openai", claude: "api" },
  });

type Sent = { url: URL; apiKey: string | null; authorization: string | null };

let sent: Sent[] = [];
let lines: Record<string, unknown>[] = [];
let realFetch: typeof fetch;
let restoreSink: () => void = () => {};

const AWS_VARIABLES = ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"] as const;
const savedAws = AWS_VARIABLES.map((name) => process.env[name]);

before(() => {
  for (const name of AWS_VARIABLES) process.env[name] = "test";
});

after(() => {
  AWS_VARIABLES.forEach((name, index) => {
    if (savedAws[index] === undefined) delete process.env[name];
    else process.env[name] = savedAws[index];
  });
});

beforeEach(() => {
  sent = [];
  lines = [];
  realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(String(input), init);
    sent.push({
      url: new URL(request.url),
      apiKey: request.headers.get("x-api-key"),
      authorization: request.headers.get("authorization"),
    });
    return new Response(
      JSON.stringify({
        id: "msg_1",
        type: "message",
        role: "assistant",
        model: "claude-sonnet-5-5",
        content: [{ type: "text", text: "ok" }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
  restoreSink = setModelCallSink({
    info: (fields) => void lines.push(fields),
    warn: (fields) => void lines.push(fields),
  });
});

afterEach(() => {
  globalThis.fetch = realFetch;
  restoreSink();
});

test("an organization's providers are the port's answer for it", async () => {
  const port = routing();
  assert.deepEqual(await providersFor(ORG_EU, { port }), {
    decisions: "typesafe",
    claude: "bedrock",
  });
  assert.deepEqual(port.asked, [ORG_EU]);
});

test("a call with no organization keeps the configuration and asks no port", async () => {
  const port = routing();
  assert.deepEqual(await providersFor(null, { port }), {});
  assert.deepEqual(await providersFor(undefined, { port }), {});
  assert.deepEqual(port.asked, []);
});

test("a call with no organization asks the port's platform answer when it has one", async () => {
  const port = {
    ...routing(),
    forPlatform: async () => ({ decisions: "levanto" as const, claude: "bedrock" as const }),
  };
  assert.deepEqual(await providersFor(null, { port }), { decisions: "levanto", claude: "bedrock" });
  assert.deepEqual(
    await providersForProject(PROJECT_EU, { port, organizationOf: async () => null }),
    { decisions: "levanto", claude: "bedrock" },
    "a project with no organization found takes the platform answer too",
  );
});

test("a platform answer of null keeps the configuration, and a failing one fails the ask", async () => {
  const keeps = { ...routing(), forPlatform: async () => null };
  assert.deepEqual(await providersFor(null, { port: keeps }), {});
  const fails = {
    ...routing(),
    forPlatform: async () => {
      throw new Error("routing store down");
    },
  };
  await assert.rejects(providersFor(undefined, { port: fails }), /routing store down/);
});

test("a project's providers are its organization's", async () => {
  const port = routing();
  const asked: string[] = [];
  const organizationOf = async (projectId: string) => {
    asked.push(projectId);
    return projectId === PROJECT_EU ? ORG_EU : null;
  };
  assert.deepEqual(await providersForProject(PROJECT_EU, { port, organizationOf }), {
    decisions: "typesafe",
    claude: "bedrock",
  });
  assert.deepEqual(await providersForProject("unknown", { port, organizationOf }), {});
  assert.deepEqual(asked, [PROJECT_EU, "unknown"]);
  assert.deepEqual(port.asked, [ORG_EU]);
});

test("a port that fails fails the ask, so no call is made on a guess", async () => {
  const port = {
    forOrganization: async () => {
      throw new Error("routing store down");
    },
  };
  await assert.rejects(providersFor(ORG_EU, { port }), /routing store down/);
});

test("without an edition's port, each call keeps its configuration and no project is read", async () => {
  const organizationOf = async () => {
    throw new Error("the project was read");
  };
  assert.deepEqual(await providersFor(ORG_EU), {});
  assert.deepEqual(await providersForProject(PROJECT_EU, { organizationOf }), {});
});

test("two organizations in one process reach different Claude backends and decision vendors", async () => {
  const port = routing();
  const eu = await providersFor(ORG_EU, { port });
  const us = await providersFor(ORG_US, { port });

  const params = {
    model: "claude-sonnet-5-5",
    max_tokens: 10,
    messages: [{ role: "user" as const, content: "hi" }],
  };
  const euClient = anthropicClient({ maxRetries: 0 }, CONFIG, eu.claude);
  const usClient = anthropicClient({ maxRetries: 0 }, CONFIG, us.claude);
  assert.ok(euClient && usClient, "each organization has a client");
  await euClient.messages.create(params);
  await usClient.messages.create(params);

  const [toEu, toUs] = sent;
  assert.ok(toEu && toUs, "both calls were sent");
  assert.equal(toEu.url.hostname, "bedrock-runtime.eu-central-1.amazonaws.com");
  assert.equal(toEu.apiKey, null, "a Bedrock call never sends the API key");
  assert.match(toEu.authorization ?? "", /^AWS4-HMAC-SHA256 /);
  assert.equal(toUs.url.hostname, "api.anthropic.com");
  assert.equal(toUs.apiKey, "sk-ant-must-not-reach-bedrock");

  assert.equal(resolveDecisionEngine(CONFIG, eu.decisions)?.name, "typesafe");
  assert.equal(resolveDecisionEngine(CONFIG, eu.decisions)?.apiKey, "ts-1");
  assert.equal(resolveDecisionEngine(CONFIG, us.decisions)?.name, "openai");
  assert.equal(resolveDecisionEngine(CONFIG, us.decisions)?.apiKey, "sk-openai");
});

test("each model call's line names the backend that served it", async () => {
  const port = routing();
  for (const organizationId of [ORG_EU, ORG_US]) {
    const { claude } = await providersFor(organizationId, { port });
    const text = models.text("workflow_label", { config: CONFIG, claude, environment: "test" });
    assert.ok(text, `a model for ${organizationId}`);
    await text.complete({ system: "s", user: "u", maxTokens: 10, maxRetries: 0 });
  }
  assert.deepEqual(
    sent.map((request) => request.url.hostname),
    ["bedrock-runtime.eu-central-1.amazonaws.com", "api.anthropic.com"],
  );
  assert.deepEqual(
    lines.map((line) => [line.provider, line.backend]),
    [
      ["anthropic", "bedrock"],
      ["anthropic", "api"],
    ],
  );
});

test("an organization routed to none gets no model", async () => {
  const port = createFakeProviderRouting({}, { decisions: null, claude: null });
  const none = await providersFor(ORG_EU, { port });
  assert.equal(anthropicClient({}, CONFIG, none.claude), null);
  assert.equal(models.text("workflow_label", { config: CONFIG, claude: none.claude }), null);
  assert.equal(resolveDecisionEngine(CONFIG, none.decisions), null);
});
