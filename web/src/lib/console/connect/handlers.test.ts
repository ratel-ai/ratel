import assert from "node:assert/strict";
import { test } from "node:test";
import type { ApiKeyRecord, IssueApiKeyInput } from "@/lib/platform/api-key-actions";
import { presetScopes } from "@/lib/platform/api-keys/scopes";
import { createTokenBucketRateLimiter } from "@/lib/platform/rate-limit";
import { hashConnectSecret } from "./codes";
import {
  type ConnectProject,
  type ConnectRouteDeps,
  handleClaimRequest,
  handleDeviceRequest,
  handleDeviceTokenRequest,
} from "./handlers";
import type { ConnectGrant, NewConnectGrant } from "./schema";

const NOW = new Date("2026-12-10T12:00:00Z");
const PROJECT: ConnectProject = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Shop agent",
  organizationId: "22222222-2222-4222-8222-222222222222",
};
const KEY = "rtl_pub_SECRETSECRETSECRETSECRET";
const CODE = "RC-7K2M9QXA";

function grant(over: Partial<ConnectGrant> = {}): ConnectGrant {
  return {
    id: "g1",
    kind: "code",
    secretHash: hashConnectSecret(CODE),
    userCode: null,
    projectId: PROJECT.id,
    client: null,
    host: null,
    requestedFrom: null,
    createdBy: "user_1",
    createdAt: NOW,
    expiresAt: new Date(NOW.getTime() + 15 * 60_000),
    status: "pending",
    decidedBy: null,
    decidedAt: null,
    usedAt: null,
    usedFrom: null,
    apiKeyId: null,
    scopes: null,
    ...over,
  };
}

function limiter(perMinute = 1000) {
  return createTokenBucketRateLimiter({
    limitPerMinute: perMinute,
    burst: perMinute,
    now: () => NOW.getTime(),
  });
}

function harness(over: Partial<ConnectRouteDeps> = {}, grants: ConnectGrant[] = [grant()]) {
  const rows = new Map(grants.map((g) => [g.secretHash, { ...g }]));
  const issued: IssueApiKeyInput[] = [];
  const recorded: [string, string][] = [];
  const tracked: unknown[] = [];
  const logs: string[] = [];
  const deps: ConnectRouteDeps = {
    now: () => NOW,
    baseUrl: "https://ratel.example.com/",
    offForAll: () => false,
    enabledFor: async () => true,
    findBySecret: async (hash, kind) => {
      const row = rows.get(hash);
      return row && row.kind === kind ? { ...row } : null;
    },
    lock: async (hash, kind, input) => {
      const row = rows.get(hash);
      const ready = kind === "code" ? "pending" : "approved";
      if (!row || row.kind !== kind || row.status !== ready) return null;
      if (row.expiresAt.getTime() <= input.now.getTime()) return null;
      Object.assign(row, {
        status: "used",
        usedAt: input.now,
        usedFrom: input.usedFrom,
        host: row.host ?? input.host,
      });
      return { ...row };
    },
    release: async (g) => {
      const row = rows.get(g.secretHash);
      if (row)
        Object.assign(row, {
          status: g.kind === "code" ? "pending" : "approved",
          usedAt: null,
          usedFrom: null,
        });
    },
    recordKey: async (grantId, apiKeyId) => {
      recorded.push([grantId, apiKeyId]);
    },
    insert: async (input: NewConnectGrant) => {
      const row = grant({
        projectId: null,
        createdBy: null,
        ...input,
        id: `g${rows.size + 1}`,
      } as Partial<ConnectGrant>);
      rows.set(row.secretHash, row);
      return row;
    },
    getProject: async (id) => (id === PROJECT.id ? PROJECT : null),
    issueKey: async (input) => {
      issued.push(input);
      return {
        ok: true,
        plaintext: KEY,
        record: { id: "key-1", keyPrefix: "rtl_pub_test" } as ApiKeyRecord,
      };
    },
    trackKeyCreated: async (project, keyPrefix) => {
      tracked.push([project.id, keyPrefix]);
    },
    limiters: {
      claimPerSource: limiter(),
      claimPerCode: limiter(),
      devicePerSource: limiter(),
      tokenPerDevice: limiter(),
    },
    logWarn: (fields, message) => logs.push(JSON.stringify(fields) + message),
    ...over,
  };
  return { deps, rows, issued, recorded, tracked, logs };
}

function post(path: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`https://ratel.example.com${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.9", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const claim = (body: unknown, h = harness()) =>
  handleClaimRequest(post("/api/v1/connect/claim", body), h.deps);

/* — claim ———————————————————————————————————————————————————————————————————— */

test("a code minted to push issues a key with the push scopes too", async () => {
  const scopes = [
    "ingest:traces",
    "ingest:logs",
    "ingest:events",
    "sandboxes:read",
    "sandboxes:write",
  ];
  const h = harness({}, [grant({ scopes })]);
  const response = await claim({ code: CODE, host: "laptop" }, h);
  assert.equal(response.status, 200);
  assert.deepEqual(h.issued[0]?.scopes, scopes);
});

test("a good code is claimed once for an ingest key named after the host", async () => {
  const h = harness();
  const response = await handleClaimRequest(
    post("/api/v1/connect/claim", { code: " rc-7k2m9qxa ", host: "laptop" }),
    h.deps,
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), {
    apiKey: KEY,
    baseUrl: "https://ratel.example.com/api/v1",
    tracesUrl: "https://ratel.example.com/v1/traces",
    project: { id: PROJECT.id, name: PROJECT.name },
    traceUrlTemplate: `https://ratel.example.com/project/${PROJECT.id}/traces/{traceId}`,
  });
  assert.deepEqual(h.issued, [
    {
      organizationId: PROJECT.organizationId,
      projectId: PROJECT.id,
      name: "ratel connect · laptop · 2026-12-10",
      expiresAt: null,
      scopes: [...presetScopes("ingest")],
      source: "connect_code",
    },
  ]);
  assert.deepEqual(h.recorded, [["g1", "key-1"]]);
  assert.deepEqual(
    h.tracked,
    [[PROJECT.id, "rtl_pub_test"]],
    "api_key_created, with the prefix only",
  );
  const row = h.rows.get(hashConnectSecret(CODE));
  assert.equal(row?.usedFrom, "203.0.113.9");

  const again = await handleClaimRequest(post("/api/v1/connect/claim", { code: CODE }), h.deps);
  assert.equal(again.status, 410);
  assert.equal(h.issued.length, 1);
});

test("a malformed code is 400; an unknown, expired or used one is 410", async () => {
  for (const body of [{}, { code: "nope" }, "not json", [CODE], { code: 12 }]) {
    assert.equal((await claim(body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await claim({ code: "RC-00000000" })).status, 410);
  const expired = harness({}, [grant({ expiresAt: NOW })]);
  assert.equal((await claim({ code: CODE }, expired)).status, 410);
  const used = harness({}, [grant({ status: "used" })]);
  assert.equal((await claim({ code: CODE }, used)).status, 410);
  assert.equal(used.issued.length, 0);
});

test("the switch: 404 before anything is read while off for all, and for a project it is off for", async () => {
  let read = 0;
  const off = harness({
    offForAll: () => true,
    findBySecret: async () => {
      read += 1;
      return null;
    },
  });
  assert.equal((await claim({ code: CODE }, off)).status, 404);
  assert.equal(
    (await handleDeviceRequest(post("/api/v1/connect/device", { client: "ratel-cli" }), off.deps))
      .status,
    404,
  );
  assert.equal(
    (
      await handleDeviceTokenRequest(
        post("/api/v1/connect/device/token", { deviceCode: "x" }),
        off.deps,
      )
    ).status,
    404,
  );
  assert.equal(read, 0);

  const notForThis = harness({ enabledFor: async () => false });
  assert.equal((await claim({ code: CODE }, notForThis)).status, 404);
  assert.equal(notForThis.issued.length, 0);
});

test("claims are rate limited per address and per code", async () => {
  const perSource = harness();
  perSource.deps.limiters.claimPerSource = createTokenBucketRateLimiter({
    limitPerMinute: 2,
    burst: 2,
    now: () => NOW.getTime(),
  });
  assert.equal((await claim({ code: "RC-00000001" }, perSource)).status, 410);
  assert.equal((await claim({ code: "RC-00000002" }, perSource)).status, 410);
  const third = await claim({ code: CODE }, perSource);
  assert.equal(third.status, 429);
  assert.ok(Number(third.headers.get("retry-after")) >= 1);
  // Another address still gets through.
  const other = await handleClaimRequest(
    post("/api/v1/connect/claim", { code: CODE }, { "x-forwarded-for": "198.51.100.1" }),
    perSource.deps,
  );
  assert.equal(other.status, 200);

  const perCode = harness();
  perCode.deps.limiters.claimPerCode = createTokenBucketRateLimiter({
    limitPerMinute: 1,
    burst: 1,
    now: () => NOW.getTime(),
  });
  assert.equal((await claim({ code: CODE }, perCode)).status, 200);
  assert.equal((await claim({ code: CODE }, perCode)).status, 429);
});

test("a key that cannot be issued releases the code and says why, without the key", async () => {
  const refused = harness({ issueKey: async () => ({ ok: false, error: "Not yet." }) });
  const response = await claim({ code: CODE }, refused);
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: "Not yet." });
  assert.equal(refused.rows.get(hashConnectSecret(CODE))?.status, "pending");

  const failing = harness({
    issueKey: async () => {
      throw new Error(`db down near ${KEY}`);
    },
  });
  const failed = await claim({ code: CODE }, failing);
  assert.equal(failed.status, 500);
  assert.ok(!(await failed.text()).includes(KEY));
  assert.equal(failing.rows.get(hashConnectSecret(CODE))?.status, "pending");
});

/* — device flow ———————————————————————————————————————————————————————————————— */

test("the device flow: pending, approved, then the key once", async () => {
  const h = harness({}, []);
  const started = await handleDeviceRequest(
    post("/api/v1/connect/device", { client: "ratel-cli", host: "build-box" }),
    h.deps,
  );
  assert.equal(started.status, 200);
  const device = (await started.json()) as Record<string, string | number>;
  assert.match(String(device.deviceCode), /^rcd_/);
  assert.match(String(device.userCode), /^[A-Z]{4}-[A-Z]{4}$/);
  assert.equal(device.verificationUrl, "https://ratel.example.com/connect");
  assert.equal(
    device.verificationUrlComplete,
    `https://ratel.example.com/connect?code=${device.userCode}`,
  );
  assert.equal(device.interval, 5);
  assert.equal(device.expiresIn, 900);

  const row = h.rows.get(hashConnectSecret(String(device.deviceCode)));
  assert.equal(row?.host, "build-box");
  assert.equal(row?.client, "ratel-cli");
  assert.equal(row?.requestedFrom, "203.0.113.9");
  assert.equal(row?.projectId, null);

  const poll = () =>
    handleDeviceTokenRequest(
      post("/api/v1/connect/device/token", { deviceCode: device.deviceCode }),
      h.deps,
    );
  const pending = await poll();
  assert.equal(pending.status, 428);
  assert.deepEqual(await pending.json(), { status: "pending" });

  if (row) Object.assign(row, { status: "approved", projectId: PROJECT.id });
  const approved = await poll();
  assert.equal(approved.status, 200);
  const body = (await approved.json()) as { apiKey: string };
  assert.equal(body.apiKey, KEY);
  assert.equal(h.issued[0]?.name, "ratel connect · build-box · 2026-12-10");
  assert.equal(h.issued[0]?.source, "connect_device");

  assert.equal((await poll()).status, 410, "once");
});

test("a device names its project: the name rides to /connect, not into the grant", async () => {
  const h = harness({}, []);
  const started = await handleDeviceRequest(
    post("/api/v1/connect/device", {
      client: "ratel-cli",
      host: "box",
      name: " shop\u0007 agent ",
    }),
    h.deps,
  );
  const device = (await started.json()) as Record<string, string>;
  assert.equal(
    device.verificationUrlComplete,
    `https://ratel.example.com/connect?code=${device.userCode}&name=shop%20agent`,
  );
  const long = await handleDeviceRequest(
    post("/api/v1/connect/device", { client: "ratel-cli", name: "x".repeat(200) }),
    h.deps,
  );
  const named = new URL(
    String(((await long.json()) as Record<string, string>).verificationUrlComplete),
  );
  assert.equal(named.searchParams.get("name"), "x".repeat(60));
});

test("the key comes with the project's onboarding link while the flow is on for it", async () => {
  const on = harness({ onboardingFor: async (project) => project.id === PROJECT.id });
  const body = (await (await claim({ code: CODE }, on)).json()) as Record<string, unknown>;
  assert.equal(body.onboardingUrl, `https://ratel.example.com/onboarding/${PROJECT.id}`);
  const off = harness({ onboardingFor: async () => false });
  const plain = (await (await claim({ code: CODE }, off)).json()) as Record<string, unknown>;
  assert.equal("onboardingUrl" in plain, false);
  const failing = harness({
    onboardingFor: async () => {
      throw new Error("flag read failed");
    },
  });
  const kept = await claim({ code: CODE }, failing);
  assert.equal(kept.status, 200, "a failed read only drops the link");
});

test("a denied device is 403, an expired one 410, a malformed code 400", async () => {
  const deviceCode = `rcd_${"a".repeat(43)}`;
  const base = {
    kind: "device" as const,
    secretHash: hashConnectSecret(deviceCode),
    projectId: null,
  };
  const poll = (h: ReturnType<typeof harness>) =>
    handleDeviceTokenRequest(post("/api/v1/connect/device/token", { deviceCode }), h.deps);

  const denied = harness({}, [grant({ ...base, status: "denied" })]);
  assert.equal((await poll(denied)).status, 403);
  const expired = harness({}, [grant({ ...base, expiresAt: NOW })]);
  assert.equal((await poll(expired)).status, 410);
  assert.equal((await poll(harness({}, []))).status, 410);
  const malformed = await handleDeviceTokenRequest(
    post("/api/v1/connect/device/token", { deviceCode: "rcd_short" }),
    harness().deps,
  );
  assert.equal(malformed.status, 400);
  const noClient = await handleDeviceRequest(
    post("/api/v1/connect/device", { host: "x" }),
    harness().deps,
  );
  assert.equal(noClient.status, 400);
});

test("polling one device too fast is 429", async () => {
  const deviceCode = `rcd_${"b".repeat(43)}`;
  const h = harness({}, [
    grant({ kind: "device", secretHash: hashConnectSecret(deviceCode), projectId: null }),
  ]);
  h.deps.limiters.tokenPerDevice = createTokenBucketRateLimiter({
    limitPerMinute: 1,
    burst: 1,
    now: () => NOW.getTime(),
  });
  const poll = () =>
    handleDeviceTokenRequest(post("/api/v1/connect/device/token", { deviceCode }), h.deps);
  assert.equal((await poll()).status, 428);
  assert.equal((await poll()).status, 429);
});

test("no answer but a 200 carries the key, and no log line ever does", async () => {
  const h = harness();
  const answers: string[] = [];
  for (const body of [{ code: "RC-00000000" }, { code: "bad" }]) {
    answers.push(await (await claim(body, h)).text());
  }
  const failing = harness({
    issueKey: async () => {
      throw new Error(KEY);
    },
  });
  answers.push(await (await claim({ code: CODE }, failing)).text());
  for (const text of [...answers, ...h.logs]) assert.ok(!text.includes(KEY), text);
});
