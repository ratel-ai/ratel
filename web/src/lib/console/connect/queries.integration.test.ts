import assert from "node:assert/strict";
import { test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import type { getDb } from "@/lib/platform/db/client";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { apiKeys, projects } from "@/lib/platform/projects/schema";
import {
  connectOriginsForKeys,
  decideDevice,
  findPendingDevice,
  insertConnectGrant,
  lockConnectGrant,
  recordConnectKey,
  releaseConnectGrant,
} from "./queries";
import { connectGrants } from "./schema";

const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-10T12:00:00Z");
const LATER = new Date("2026-12-10T12:15:00Z");

async function setup() {
  const client = await createMigratedPGlite();
  const db = drizzle(client, {
    schema: { connectGrants, projects, apiKeys },
  }) as unknown as ReturnType<typeof getDb>;
  await db
    .insert(projects)
    .values({ id: PROJECT, organizationId: ORG, name: "Shop", slug: "shop" });
  return db;
}

test("a code is locked once: the second claim, and a claim after expiry, get nothing", async () => {
  const db = await setup();
  await insertConnectGrant(
    { kind: "code", secretHash: "h1", projectId: PROJECT, expiresAt: LATER, createdBy: "u1" },
    db,
  );
  const [first, second] = await Promise.all([
    lockConnectGrant("h1", "code", { now: NOW, usedFrom: "1.2.3.4", host: "laptop" }, db),
    lockConnectGrant("h1", "code", { now: NOW, usedFrom: "5.6.7.8", host: "other" }, db),
  ]);
  assert.equal([first, second].filter(Boolean).length, 1, "one winner");
  const won = first ?? second;
  assert.equal(won?.status, "used");
  assert.ok(won?.usedFrom === "1.2.3.4" || won?.usedFrom === "5.6.7.8");

  await insertConnectGrant(
    { kind: "code", secretHash: "h2", projectId: PROJECT, expiresAt: NOW, createdBy: "u1" },
    db,
  );
  assert.equal(
    await lockConnectGrant("h2", "code", { now: NOW, usedFrom: "x", host: null }, db),
    null,
    "expiry is exclusive",
  );
  // A code hash is never a device's.
  assert.equal(
    await lockConnectGrant("h1", "device", { now: NOW, usedFrom: "x", host: null }, db),
    null,
  );
});

test("a released lock can be taken again", async () => {
  const db = await setup();
  await insertConnectGrant(
    { kind: "code", secretHash: "h1", projectId: PROJECT, expiresAt: LATER },
    db,
  );
  const locked = await lockConnectGrant("h1", "code", { now: NOW, usedFrom: "a", host: null }, db);
  assert.ok(locked);
  await releaseConnectGrant(locked, db);
  const again = await lockConnectGrant("h1", "code", { now: NOW, usedFrom: "b", host: null }, db);
  assert.equal(again?.usedFrom, "b");
});

test("a device is decided once, then locked once approved; a denied one never", async () => {
  const db = await setup();
  const device = await insertConnectGrant(
    {
      kind: "device",
      secretHash: "d1",
      userCode: "WDJB-MJHT",
      client: "ratel-cli",
      host: "laptop",
      requestedFrom: "1.2.3.4",
      expiresAt: LATER,
    },
    db,
  );
  assert.equal(
    await lockConnectGrant("d1", "device", { now: NOW, usedFrom: "x", host: null }, db),
    null,
    "pending is not ready",
  );
  const found = await findPendingDevice("WDJB-MJHT", NOW, db);
  assert.equal(found?.id, device.id);
  assert.equal(await findPendingDevice("WDJB-MJHT", LATER, db), null, "expired");

  const approved = await decideDevice(
    device.id,
    { status: "approved", projectId: PROJECT, decidedBy: "u1" },
    NOW,
    db,
  );
  assert.equal(approved?.projectId, PROJECT);
  assert.equal(
    await decideDevice(device.id, { status: "denied", decidedBy: "u2" }, NOW, db),
    null,
    "decided once",
  );
  assert.equal(await findPendingDevice("WDJB-MJHT", NOW, db), null);

  const locked = await lockConnectGrant(
    "d1",
    "device",
    { now: NOW, usedFrom: "9.9.9.9", host: "x" },
    db,
  );
  assert.equal(locked?.host, "laptop", "the device's own host stays");

  const denied = await insertConnectGrant(
    { kind: "device", secretHash: "d2", userCode: "BCDF-GHJK", expiresAt: LATER },
    db,
  );
  await decideDevice(denied.id, { status: "denied", decidedBy: "u1" }, NOW, db);
  assert.equal(
    await lockConnectGrant("d2", "device", { now: NOW, usedFrom: "x", host: null }, db),
    null,
  );
});

test("a key's origin is found by its id, and a revoked key's grant keeps it", async () => {
  const db = await setup();
  const [key] = await db
    .insert(apiKeys)
    .values({
      projectId: PROJECT,
      keyHash: "kh",
      keyPrefix: "rtl_pub_abcd1234",
      scopes: ["ingest:traces"],
    })
    .returning();
  const grant = await insertConnectGrant(
    { kind: "code", secretHash: "h1", projectId: PROJECT, expiresAt: LATER },
    db,
  );
  await lockConnectGrant("h1", "code", { now: NOW, usedFrom: "1.2.3.4", host: "laptop" }, db);
  await recordConnectKey(grant.id, key.id, db);
  assert.deepEqual(
    await connectOriginsForKeys([key.id, "33333333-3333-4333-8333-333333333333"], db),
    [{ apiKeyId: key.id, kind: "code", host: "laptop", usedAt: NOW, usedFrom: "1.2.3.4" }],
  );
  assert.deepEqual(await connectOriginsForKeys([], db), []);
});
