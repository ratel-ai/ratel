import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, beforeEach, test } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { resolveConfig } from "@/config";
import { consoleUserAgentSchema, idempotencyKeySchema } from "@/lib/contracts/cloud-remote";
import { createLogger } from "@/lib/platform/logger";
import webPackage from "../../../../package.json";
import {
  createRatelCloudClient,
  RATEL_CONSOLE_USER_AGENT,
  RatelCloudError,
  RatelCloudUnavailable,
  ratelCloudClient,
  uploadDeadlineMs,
} from "./client";

const KEY = "rck_test_secret_9137";
const VECTORS = join(import.meta.dirname, "../../contracts/cloud-remote/vectors/valid");
const vector = (file: string) => JSON.parse(readFileSync(join(VECTORS, file), "utf8"));

type Sent = { url: string; init: RequestInit };
let sent: Sent[];
let answers: Array<(sent: Sent) => Response | Promise<Response>>;
let logs: string;

const fakeFetch: typeof fetch = async (input, init = {}) => {
  const call = { url: String(input), init };
  sent.push(call);
  const answer = answers.shift();
  if (!answer) throw new Error("no answer left");
  return answer(call);
};

const json =
  (status: number, body: unknown, headers: Record<string, string> = {}) =>
  () =>
    new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", ...headers },
    });

function client(baseUrl = "https://cloud.example.com", doFetch = fakeFetch) {
  const destination = new Writable({
    write(chunk, _encoding, done) {
      logs += String(chunk);
      done();
    },
  });
  return createRatelCloudClient({
    apiKey: KEY,
    baseUrl,
    fetch: doFetch,
    retryMs: 1,
    logger: createLogger({ level: "debug", destination }),
  });
}

const headersOf = (call: Sent | undefined) => new Headers(call?.init.headers);

beforeEach(() => {
  sent = [];
  answers = [];
  logs = "";
});

let realFetch: typeof fetch;
beforeEach(() => {
  realFetch = globalThis.fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("with no RATEL_CLOUD_API_KEY there is no client, and no request leaves the install", () => {
  let fetched = 0;
  globalThis.fetch = (async () => {
    fetched += 1;
    return new Response();
  }) as typeof fetch;
  assert.equal(ratelCloudClient(resolveConfig({ env: {} }).ratelCloud), null);
  assert.equal(fetched, 0);
});

test("the User-Agent of each request is ratel-console/<version> (oss)", async () => {
  assert.equal(RATEL_CONSOLE_USER_AGENT, `ratel-console/${webPackage.version} (oss)`);
  assert.ok(consoleUserAgentSchema.safeParse(RATEL_CONSOLE_USER_AGENT).success);
  answers.push(json(200, vector("getAccount.response.on.json")));
  answers.push(json(202, vector("createVm.response.starting.json")));
  answers.push(json(204, undefined));
  const cloud = client();
  await cloud.call("getAccount");
  await cloud.call("createVm", { body: vector("createVm.body.run.json") });
  await cloud.call("deleteVm", { ids: { vmId: "vm_1" } });
  assert.equal(sent.length, 3);
  for (const call of sent)
    assert.equal(headersOf(call).get("user-agent"), RATEL_CONSOLE_USER_AGENT);
});

test("the key goes only to the origin of RATEL_CLOUD_URL, and no redirect is followed", async () => {
  answers.push(json(200, vector("getAccount.response.on.json")));
  await client("https://cloud.example.com/some/path?x=1").call("getAccount");
  assert.equal(sent[0]?.url, "https://cloud.example.com/api/cloud/v1/account");
  assert.equal(headersOf(sent[0]).get("authorization"), `Bearer ${KEY}`);
  assert.equal(sent[0]?.init.redirect, "manual");

  answers.push(
    () => new Response(null, { status: 302, headers: { location: "https://evil.example/" } }),
  );
  await assert.rejects(client().call("getAccount"), RatelCloudUnavailable);
  assert.equal(sent.length, 2, "the redirect is not followed and not tried again");
});

test("an upload target gets no Ratel key, only its own headers", async () => {
  answers.push(json(200, vector("createUpload.response.target.json")));
  answers.push(() => new Response(null, { status: 200 }));
  const cloud = client();
  const { target } = await cloud.call("createUpload", {
    ids: { vmId: "vm_1" },
    body: { path: "/home/user/bundle.tar", bytes: 3 },
  });
  await cloud.upload(target, new Uint8Array([1, 2, 3]), 3);
  const upload = sent[1];
  assert.equal(upload?.url, target.url);
  assert.equal(upload?.init.redirect, "manual");
  const headers = headersOf(upload);
  assert.equal(headers.get("authorization"), null);
  assert.equal(headers.get("content-type"), "application/octet-stream");
  assert.ok(![...headers.values()].some((value) => value.includes(KEY)));
  assert.ok(!upload?.url.includes(KEY));
});

test("an http upload target is refused unless RATEL_CLOUD_URL is itself on a loopback host", async () => {
  const { target } = vector("createUpload.response.http-loopback-dev.json");
  await assert.rejects(
    client("https://cloud.example.com").upload(target, new Uint8Array(1), 1),
    (error: unknown) =>
      error instanceof RatelCloudUnavailable && /http upload target/.test(error.message),
  );
  assert.equal(sent.length, 0, "no byte leaves the install");

  answers.push(() => new Response(null, { status: 200 }));
  await client("http://localhost:3100").upload(target, new Uint8Array(1), 1);
  assert.equal(sent[0]?.url, target.url);
});

test("a download target gets no Ratel key; it gives exactly the bytes it names", async () => {
  const target = {
    url: "https://objects.example.com/bundle?sig=1",
    method: "GET" as const,
    headers: {},
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };
  answers.push(() => new Response(new Uint8Array([7, 8, 9]), { status: 200 }));
  const chunks: Uint8Array[] = [];
  for await (const chunk of await client().download(target, 3)) chunks.push(chunk);
  assert.deepEqual([...Buffer.concat(chunks)], [7, 8, 9]);
  const call = sent[0];
  assert.equal(call?.url, target.url);
  assert.equal(call?.init.method, "GET");
  assert.equal(call?.init.redirect, "manual");
  assert.equal(headersOf(call).get("authorization"), null);

  answers.push(() => new Response(new Uint8Array([1, 2]), { status: 200 }));
  const short = await client().download(target, 3);
  await assert.rejects(
    (async () => {
      for await (const _ of short);
    })(),
    (error: unknown) => error instanceof RatelCloudUnavailable && /3 bytes/.test(error.message),
  );

  answers.push(() => new Response(null, { status: 403 }));
  await assert.rejects(
    client().download(target, 3),
    (error: unknown) => error instanceof RatelCloudUnavailable && /403/.test(error.message),
  );
  await assert.rejects(
    client("https://cloud.example.com").download({ ...target, url: "http://localhost:9/b" }, 3),
    (error: unknown) => error instanceof RatelCloudUnavailable && /http/.test(error.message),
  );
});

test("a download that is read late still gives its bytes", async () => {
  // `fetch` cancels the body of a response that nothing refers to. The collector finds such a one.
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void;
  const server = createServer((_request, response) => response.end("abc"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${port}/bundle`;
    const body = await client("http://127.0.0.1:1", fetch).download(
      { method: "GET", url, headers: {}, expiresAt: "2026-12-01T00:00:00.000Z" },
      3,
    );
    for (let round = 0; round < 5; round++) {
      collect();
      await new Promise((resolve) => setImmediate(resolve));
    }
    const chunks: Uint8Array[] = [];
    for await (const chunk of body) chunks.push(chunk);
    assert.equal(Buffer.concat(chunks).toString(), "abc");
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("the deadline of an upload grows with its size: 10 minutes plus one second a MB", () => {
  assert.equal(uploadDeadlineMs(0, 30_000), 10 * 60_000);
  assert.equal(uploadDeadlineMs(1_000_000, 30_000), 10 * 60_000 + 1_000);
  assert.equal(uploadDeadlineMs(4_000_000_000, 30_000), 10 * 60_000 + 4_000_000);
  assert.equal(uploadDeadlineMs(1, 20 * 60_000), 20 * 60_000 + 1_000);
});

test("each endpoint with idempotent: true gets an Idempotency-Key, kept on each try", async () => {
  answers.push(json(503, { message: "down" }));
  answers.push(json(202, vector("createVm.response.starting.json")));
  answers.push(json(200, vector("getVm.response.running.json")));
  const cloud = client();
  await cloud.call("createVm", { body: vector("createVm.body.run.json") });
  const [first, second] = sent.map((call) => headersOf(call).get("idempotency-key"));
  assert.ok(idempotencyKeySchema.safeParse(first).success);
  assert.equal(second, first);
  await cloud.call("getVm", { ids: { vmId: "vm_1" } });
  assert.equal(headersOf(sent[2]).get("idempotency-key"), null);
});

test("each error code of the contract is a typed error with its fields", async () => {
  for (const file of [
    "error.unauthorized.json",
    "error.forbidden-scope.json",
    "error.quota-exceeded.json",
    "error.too-large.json",
  ]) {
    const body = vector(file);
    const status = { unauthorized: 401, forbidden_scope: 403, quota_exceeded: 429, too_large: 413 }[
      body.error.code as string
    ] as number;
    answers.push(json(status, body));
    const failure = await client()
      .call("getAccount")
      .then(
        () => null,
        (error: unknown) => error,
      );
    assert.ok(failure instanceof RatelCloudError, file);
    assert.equal(failure.code, body.error.code);
    assert.equal(failure.status, status);
    assert.equal(failure.retryAfterS, body.error.retryAfterS ?? null);
    assert.deepEqual(failure.quota, body.error.quota ?? null);
  }
});

test("an answer that does not match the contract is refused", async () => {
  answers.push(json(200, { organization: { name: "Acme" } }));
  await assert.rejects(client().call("getAccount"), /does not match the contract/);
});

test("a request that does not match the contract does not leave the install", async () => {
  await assert.rejects(
    client().call("execVm", { ids: { vmId: "vm_1" }, body: { command: "", timeoutS: 30 } }),
    (error: unknown) => error instanceof RatelCloudError && error.code === "invalid",
  );
  assert.equal(sent.length, 0);
});

test("a call that does not answer ends at its deadline", async () => {
  answers.push(
    ({ init }) =>
      new Promise((_, reject) =>
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason)),
      ),
  );
  answers.push(json(200, vector("getAccount.response.on.json")));
  const started = Date.now();
  await client().call("getAccount", { timeoutMs: 20 });
  assert.ok(Date.now() - started < 5_000);
  assert.equal(sent.length, 2);
});

test("a 5xx goes again, and the next answer is the answer of the call", async () => {
  answers.push(json(502, { message: "bad gateway" }));
  answers.push(json(503, { message: "down" }));
  answers.push(json(200, vector("getAccount.response.on.json")));
  const account = await client().call("getAccount");
  assert.equal(account.organization.name, "Acme");
  assert.equal(sent.length, 3);
});

/** A 200 whose body stream breaks after the headers came. */
const brokenBody = () =>
  new Response(
    new ReadableStream({
      pull(controller) {
        controller.error(new TypeError("terminated"));
      },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );

test("a body that breaks while it is read goes again, and the next answer is the answer of the call", async () => {
  answers.push(brokenBody);
  answers.push(json(200, vector("getAccount.response.on.json")));
  const account = await client().call("getAccount");
  assert.equal(account.organization.name, "Acme");
  assert.equal(sent.length, 2);
});

test("a body that breaks on each try is a transient RatelCloudUnavailable after the last try", async () => {
  answers.push(brokenBody, brokenBody, brokenBody);
  const failure = await client()
    .call("getAccount")
    .then(
      () => null,
      (error: unknown) => error,
    );
  assert.ok(failure instanceof RatelCloudUnavailable, String(failure));
  assert.equal(failure.transient, true);
  assert.equal(sent.length, 3);
});

test("a repeat after a lost try that Cloud refuses as invalid (the first still runs) is not a second run", async () => {
  answers.push(
    ({ init }) =>
      new Promise((_, reject) =>
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason)),
      ),
  );
  answers.push(json(400, { error: { code: "invalid", message: "The key is in use." } }));
  const failure = await client()
    .call("execVm", {
      ids: { vmId: "vm_1" },
      body: vector("execVm.body.short.json"),
      timeoutMs: 20,
    })
    .then(
      () => null,
      (error: unknown) => error,
    );
  assert.ok(failure instanceof RatelCloudUnavailable, String(failure));
  assert.equal(failure.transient, false);
  assert.match(failure.message, /may still run/);
  assert.equal(sent.length, 2, "no third try");
  const [first, second] = sent.map((call) => headersOf(call).get("idempotency-key"));
  assert.equal(second, first);
});

test("an invalid answer with no lost try before it stays a typed invalid", async () => {
  answers.push(json(503, { message: "down" }));
  answers.push(json(400, { error: { code: "invalid", message: "The body is wrong." } }));
  await assert.rejects(
    client().call("execVm", { ids: { vmId: "vm_1" }, body: vector("execVm.body.short.json") }),
    (error: unknown) => error instanceof RatelCloudError && error.code === "invalid",
  );
});

test("the key is in no log line, also when calls fail", async () => {
  answers.push(() => Promise.reject(new TypeError(`fetch failed for ${KEY}`)));
  answers.push(() => Promise.reject(new TypeError("fetch failed")));
  answers.push(() => Promise.reject(new TypeError("fetch failed")));
  await assert.rejects(client().call("getAccount"), RatelCloudUnavailable);
  answers.push(() => Promise.reject(new TypeError(`upload failed ${KEY}`)));
  await assert.rejects(
    client().upload(vector("createUpload.response.target.json").target, new Uint8Array(1), 1),
    RatelCloudUnavailable,
  );
  assert.ok(logs.includes("ratel cloud call lost"));
  assert.ok(!logs.includes(KEY));
});
