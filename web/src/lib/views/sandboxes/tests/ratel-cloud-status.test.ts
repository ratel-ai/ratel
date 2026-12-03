import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { createElement } from "react";
import { RatelCloudSettings } from "@/components/console/settings/RatelCloudSettings";
import { resolveConfig } from "@/config";
import { createRatelCloudClient, ratelCloudClient } from "@/lib/platform/ratel-cloud/client";
import { render, visibleText } from "@/lib/views/tasks/test-support";
import { RATEL_CLOUD_DISCLOSURES, ratelCloudStatus } from "../ratel-cloud-status";
import {
  type FakeRatelCloudServer,
  fail,
  startFakeRatelCloudServer,
} from "./fake-ratel-cloud-server";

let server: FakeRatelCloudServer;
before(async () => {
  server = await startFakeRatelCloudServer();
});
after(async () => {
  await server.close();
});
beforeEach(() => {
  server.requests.length = 0;
  server.intercept = () => undefined;
});

let realFetch: typeof fetch;
let fetched = 0;
beforeEach(() => {
  realFetch = globalThis.fetch;
  fetched = 0;
  globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
    fetched += 1;
    return realFetch(...args);
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const deps = (env: Record<string, string>) => ({
  config: resolveConfig({ env }),
  nodeEnv: "production",
  client: (config: Parameters<typeof ratelCloudClient>[0]) =>
    config.apiKey
      ? createRatelCloudClient({
          apiKey: config.apiKey,
          baseUrl: server.url,
          fetch: server.fetch,
          retryMs: 1,
        })
      : null,
});

test("with no key the status is not connected, and no request leaves the install", async () => {
  const status = await ratelCloudStatus({
    config: resolveConfig({ env: {} }),
    nodeEnv: "production",
    client: ratelCloudClient,
  });
  assert.equal(status.state, "not_configured");
  assert.equal(status.available, true);
  assert.equal(status.url, "https://app.ratel.sh");
  assert.deepEqual(
    status.services.map((service) => [service.key, service.on]),
    [
      ["vms", null],
      ["builds", null],
      ["simulate", null],
    ],
  );
  assert.equal(fetched, 0);
  assert.equal(server.requests.length, 0);
});

test("connected: the organization, the services that are on, the quotas, one disclosure per service", async () => {
  const status = await ratelCloudStatus(deps({ RATEL_CLOUD_API_KEY: server.apiKey }));
  assert.equal(status.state, "connected");
  assert.equal(status.organization, "Acme");
  assert.equal(status.sandboxProvider, "ratel");
  assert.deepEqual(
    status.services.map((service) => [service.key, service.on, service.disclosure]),
    [
      ["vms", true, RATEL_CLOUD_DISCLOSURES.vms],
      ["builds", false, RATEL_CLOUD_DISCLOSURES.builds],
      ["simulate", false, RATEL_CLOUD_DISCLOSURES.simulate],
    ],
  );
  assert.equal(status.quotas[0]?.name, "concurrent_vms");
  assert.ok(!JSON.stringify(status).includes(server.apiKey));
  assert.deepEqual(
    status.choices.map((choice) => choice.title),
    ["Ratel Cloud", "Boat", "Local Docker"],
  );
});

test("a refused key and a Cloud that does not answer are told apart", async () => {
  server.intercept = () => fail("unauthorized");
  const refused = await ratelCloudStatus(deps({ RATEL_CLOUD_API_KEY: "wrong" }));
  assert.equal(refused.state, "refused");
  assert.match(refused.message, /unauthorized/);
  server.intercept = () => ({ status: 503 });
  const down = await ratelCloudStatus(deps({ RATEL_CLOUD_API_KEY: server.apiKey }));
  assert.equal(down.state, "unreachable");
});

test("while Cloud does not answer, the page reads GET /account once in 15 seconds, with a 5 second deadline", async () => {
  server.intercept = () => ({ status: 503 });
  const timeouts: Array<number | undefined> = [];
  const client = createRatelCloudClient({
    apiKey: server.apiKey,
    baseUrl: server.url,
    fetch: server.fetch,
    retryMs: 1,
  });
  const watched = {
    ...client,
    call: ((name, request) => {
      timeouts.push(request?.timeoutMs);
      return client.call(name, request);
    }) as typeof client.call,
  };
  const status = { ...deps({ RATEL_CLOUD_API_KEY: server.apiKey }), client: () => watched };
  assert.equal((await ratelCloudStatus(status)).state, "unreachable");
  assert.equal((await ratelCloudStatus(status)).state, "unreachable");
  assert.deepEqual(timeouts, [5_000]);
});

test("the Cloud composition has no section, calls nothing, and names no provider", async () => {
  const status = await ratelCloudStatus(
    deps({ RATEL_COMPOSITION: "cloud", RATEL_CLOUD_API_KEY: server.apiKey, BOAT_API_KEY: "x" }),
  );
  assert.deepEqual(status, {
    available: false,
    state: "not_configured",
    message: "This is Ratel Cloud: it does not connect to itself.",
  });
  assert.equal(server.requests.length, 0);
});

test("the Ratel Cloud section shows the connection, the services, the quotas, one disclosure per service, and the equal choices, with no key input", async () => {
  const status = await connection(deps({ RATEL_CLOUD_API_KEY: server.apiKey }));
  const page = render(createElement(RatelCloudSettings, { status }), {
    pathname: "/org/acme/settings/ratel-cloud",
  });
  const text = visibleText(page);
  assert.match(text, /Connected/);
  assert.match(text, /Sandbox VMs On/);
  assert.match(text, /Sandbox builder Off/);
  for (const disclosure of Object.values(RATEL_CLOUD_DISCLOSURES))
    assert.ok(text.includes(`What leaves the install: ${disclosure}`));
  assert.match(text, /concurrent_vms : 0 of 4 used/);
  assert.match(
    text,
    /RATEL_CLOUD_API_KEY \(Ratel Cloud\): .*BOAT_API_KEY \(Boat\): .*SANDBOX_PROVIDER=local-docker \(Local Docker\): /,
  );
  assert.doesNotMatch(page, /<input|<form/);
  assert.ok(!page.includes(server.apiKey));

  const off = visibleText(
    render(createElement(RatelCloudSettings, { status: await connection(deps({})) })),
  );
  assert.match(off, /Not connected/);
  assert.match(off, /RATEL_CLOUD_API_KEY \(Ratel Cloud\)/);
});

/** The status of an install that is not Cloud, with its section. */
async function connection(deps: Parameters<typeof ratelCloudStatus>[0]) {
  const status = await ratelCloudStatus(deps);
  assert.ok(status.available);
  return status;
}
