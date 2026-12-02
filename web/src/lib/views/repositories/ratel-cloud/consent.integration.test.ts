import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { createSandboxDb, PROJECT_ID } from "@/lib/views/sandboxes/tests/support";
import {
  createDrizzleConsentStore,
  RATEL_CLOUD_SIMULATED_DISCLOSURE,
  setRatelCloudSimulated,
} from "./consent";

const NOW = new Date("2026-12-01T10:00:00Z");

// biome-ignore lint/suspicious/noExplicitAny: PGlite stands in for the Postgres client
let db: any;

beforeEach(async () => {
  ({ db } = await createSandboxDb());
});

const deps = (keySet = true) => ({
  consent: createDrizzleConsentStore(db),
  keySet: () => keySet,
  composition: "oss" as const,
  now: () => NOW,
});

test("the setting is off by default", async () => {
  assert.deepEqual(await createDrizzleConsentStore(db).get(PROJECT_ID), {
    on: false,
    turnedOnBy: null,
    turnedOnAt: null,
  });
});

test("turning it on records who turned it on and when; turning it off keeps that record", async () => {
  const on = await setRatelCloudSimulated(
    { projectId: PROJECT_ID, on: true, by: "ada@example.com" },
    deps(),
  );
  assert.deepEqual(on, {
    ok: true,
    setting: {
      on: true,
      turnedOnBy: "ada@example.com",
      turnedOnAt: NOW.toISOString(),
      disclosure: RATEL_CLOUD_SIMULATED_DISCLOSURE,
    },
  });
  const off = await setRatelCloudSimulated(
    { projectId: PROJECT_ID, on: false, by: "bob@example.com" },
    deps(),
  );
  assert.equal(off.ok && off.setting.on, false);
  assert.equal(off.ok && off.setting.turnedOnBy, "ada@example.com");
});

test("without RATEL_CLOUD_API_KEY the setting cannot be turned on, and can be turned off", async () => {
  const refused = await setRatelCloudSimulated(
    { projectId: PROJECT_ID, on: true, by: "ada@example.com" },
    deps(false),
  );
  assert.equal(refused.ok, false);
  assert.match(!refused.ok ? refused.message : "", /RATEL_CLOUD_API_KEY/);
  assert.equal((await createDrizzleConsentStore(db).get(PROJECT_ID)).on, false);
  const off = await setRatelCloudSimulated(
    { projectId: PROJECT_ID, on: false, by: "ada@example.com" },
    deps(false),
  );
  assert.equal(off.ok, true);
});

test("the disclosure says what goes to Ratel Cloud, as the upload packs it", () => {
  assert.match(RATEL_CLOUD_SIMULATED_DISCLOSURE, /whole repository at the commit/);
  assert.match(RATEL_CLOUD_SIMULATED_DISCLOSURE, /files that can hold a secret/);
  assert.match(RATEL_CLOUD_SIMULATED_DISCLOSURE, /up to 200 MiB/);
  assert.match(
    RATEL_CLOUD_SIMULATED_DISCLOSURE,
    /larger repository.*folder of the agent, its entry point and the manifests at the root/,
  );
  assert.match(RATEL_CLOUD_SIMULATED_DISCLOSURE, /redacted examples of traces/i);
  assert.match(RATEL_CLOUD_SIMULATED_DISCLOSURE, /tool calls/);
});
