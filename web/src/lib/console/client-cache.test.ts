import assert from "node:assert/strict";
import { test } from "node:test";
import { type ConfigOverride, resolveConfig } from "@/config";
import {
  CLIENT_CACHE_LIFE,
  clientCacheOn,
  projectAccess,
  rememberOnNavigation,
} from "@/lib/console/client-cache";
import type { FeatureFlagsPort } from "@/lib/contracts/feature-flags";

const OSS = "Ratel OSS";
const CLOUD = "Ratel";
const settings = (override: ConfigOverride = {}) => resolveConfig({ override });
const deps = (override: ConfigOverride, edition = OSS, port?: FeatureFlagsPort) => ({
  config: settings(override),
  edition,
  port,
  decisions: undefined,
});

test("clientCache is off with nothing set, in either edition", async () => {
  assert.equal(await clientCacheOn({ projectId: "p1" }, deps({}, OSS)), false);
  assert.equal(await clientCacheOn({ projectId: "p1" }, deps({}, CLOUD)), false);
});

test("FF_CLIENT_CACHE turns it on, and 0 keeps it off", async () => {
  assert.equal(
    await clientCacheOn({ projectId: "p1" }, deps({ flags: { clientCache: true } })),
    true,
  );
  assert.equal(
    await clientCacheOn(
      { projectId: "p1" },
      deps({ flags: { clientCache: false }, experimentalFeatures: false }),
    ),
    false,
  );
});

test("with the edition's port, the edition decides for the project unless the flag forces it", async () => {
  const asked: unknown[] = [];
  const port: FeatureFlagsPort = {
    async enabled(flag, subject) {
      asked.push([flag, subject]);
      return subject.projectId === "p1";
    },
  };
  assert.equal(await clientCacheOn({ projectId: "p1" }, deps({}, CLOUD, port)), true);
  assert.equal(await clientCacheOn({ projectId: "p2" }, deps({}, CLOUD, port)), false);
  assert.deepEqual(asked, [
    ["clientCache", { projectId: "p1" }],
    ["clientCache", { projectId: "p2" }],
  ]);
  assert.equal(
    await clientCacheOn({ projectId: "p1" }, deps({ flags: { clientCache: false } }, CLOUD, port)),
    false,
  );
});

test("the browser keeps a page short enough to see a revoked access soon, long enough to prefetch it", () => {
  // Next drops a private cache below 30 s from prefetches, and one whose entry expires within
  // 5 minutes from every prerender (cacheLife, "Prerendering behavior").
  assert.ok(CLIENT_CACHE_LIFE.stale >= 30, "stale >= 30 s");
  assert.ok(CLIENT_CACHE_LIFE.stale <= 60, "stale <= 60 s");
  assert.ok(CLIENT_CACHE_LIFE.revalidate > 0);
  assert.ok(CLIENT_CACHE_LIFE.expire >= 300, "expire >= 5 min");
});

test("project access: no database, a project the reader may see, or one they may not", async () => {
  const find = async (id: string) => (id === "mine" ? { project: { id } } : null);
  assert.equal(
    await projectAccess("mine", { dbConfigured: async () => false, find }),
    "no-database",
  );
  assert.equal(await projectAccess("mine", { dbConfigured: async () => true, find }), "open");
  assert.equal(await projectAccess("theirs", { dbConfigured: async () => true, find }), "closed");
});

test("the last project is remembered only once the reader navigates, never in a prefetch", async () => {
  const log: string[] = [];
  let navigate!: () => void;
  const navigated = new Promise<void>((resolve) => {
    navigate = resolve;
  });
  const remembering = rememberOnNavigation("p1", {
    navigation: async () => {
      log.push("waiting");
      await navigated;
      log.push("navigated");
    },
    remember: async (id) => void log.push(`remember ${id}`),
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(log, ["waiting"]);
  navigate();
  await remembering;
  assert.deepEqual(log, ["waiting", "navigated", "remember p1"]);
});

test("without the edition's memory there is nothing to remember", async () => {
  await rememberOnNavigation("p1", { navigation: async () => {}, remember: undefined });
});
