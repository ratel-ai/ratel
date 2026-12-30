import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  BUILT_MARKER,
  buildChoice,
  buildKey,
  buildsToRemove,
  keptBuilds,
  withPerfBuildSwitch,
} from "./builds.mjs";

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const RATEL = "d1de9fc2e7660000000000000000000000000000";
const EE = "3d0d5c1aaaa00000000000000000000000000000";

test("a build is named by its ratel commit and its ratel-platform commit, or oss", () => {
  assert.equal(buildKey(RATEL, EE), `${RATEL}-${EE}`);
  assert.equal(buildKey(RATEL, null), `${RATEL}-oss`);
  assert.notEqual(buildKey(RATEL, EE), buildKey(RATEL, null), "the editions are two builds");
  assert.throws(() => buildKey("d1de9fc2e", EE), /full commit/, "a short sha could match two");
  assert.throws(() => buildKey(RATEL, "main"), /ratel-platform/, "a branch moves");
});

test("a finished kept build is reused; an unfinished one, or --rebuild, is built again", () => {
  const key = buildKey(RATEL, EE);
  assert.equal(buildChoice(key, []), "build");
  assert.equal(buildChoice(key, [{ key: buildKey(RATEL, null), complete: true }]), "build");
  assert.equal(buildChoice(key, [{ key, complete: true }]), "reuse");
  assert.equal(buildChoice(key, [{ key, complete: true }], { rebuild: true }), "rebuild");
  assert.equal(buildChoice(key, [{ key, complete: false }]), "rebuild", "a run cut short");
});

test("at most three builds stay: never one in use, unfinished ones go first, then the oldest used", () => {
  const kept = [
    { key: "a", complete: true, usedAt: 4 },
    { key: "b", complete: true, usedAt: 1 },
    { key: "c", complete: false, usedAt: 9 },
    { key: "d", complete: true, usedAt: 3 },
    { key: "e", complete: true, usedAt: 2 },
  ];
  assert.deepEqual(buildsToRemove(kept, { inUse: ["a", "b"] }).sort(), ["c", "e"]);
  assert.deepEqual(buildsToRemove(kept.slice(0, 2)), [], "under the limit");
  assert.deepEqual(
    buildsToRemove(kept, { keep: 1, inUse: ["a", "b"] }).sort(),
    ["c", "d", "e"],
    "builds in use stay even past the limit",
  );
});

test("the kept builds are read from their folders: finished ones carry the marker", () => {
  const builds = mkdtempSync(join(os.tmpdir(), "perf-builds-"));
  try {
    mkdirSync(join(builds, "done"));
    writeFileSync(join(builds, "done", BUILT_MARKER), JSON.stringify({ usedAt: 42 }));
    mkdirSync(join(builds, "cut-short"));
    writeFileSync(join(builds, "a-file"), "");
    const kept = keptBuilds(builds).sort((a, b) => a.key.localeCompare(b.key));
    assert.deepEqual(
      kept.map(({ key, complete }) => ({ key, complete })),
      [
        { key: "cut-short", complete: false },
        { key: "done", complete: true },
      ],
    );
    assert.equal(kept[1]?.usedAt, 42);
    assert.deepEqual(keptBuilds(join(builds, "none")), [], "no folder yet");
  } finally {
    rmSync(builds, { recursive: true, force: true });
  }
});

test("a ref from before the switch gets it before its export; one that has it is left alone", () => {
  const old =
    "const nextConfig: NextConfig = { reactStrictMode: true };\n\nexport default nextConfig;\n";
  const patched = withPerfBuildSwitch(old);
  assert.ok(patched?.startsWith(old.replace("export default nextConfig;\n", "")));
  assert.match(
    patched ?? "",
    /RATEL_PERF_BUILD === "1"[\s\S]*ignoreBuildErrors: true[\s\S]*export default nextConfig;\n$/,
  );
  assert.equal(withPerfBuildSwitch(patched ?? ""), patched, "added once");
  assert.equal(withPerfBuildSwitch("export default {};\n"), null, "nowhere to add it");
});

/** A block of next.config.ts as Next reads it, with `env` added to this process's. */
function nextConfig(block, env) {
  const read = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      `const { default: config } = await import("./next.config.ts"); process.stdout.write(JSON.stringify(config.${block} ?? null));`,
    ],
    {
      cwd: WEB,
      encoding: "utf8",
      env: {
        ...process.env,
        RATEL_PERF_BUILD: "",
        SKIP_TYPECHECK: "",
        SKIP_SOURCE_MAPS: "",
        BUILD_CACHE: "",
        ...env,
      },
    },
  );
  assert.equal(read.status, 0, read.stderr);
  return JSON.parse(read.stdout);
}

const typescriptConfig = (env) => nextConfig("typescript", env);

test("RATEL_PERF_BUILD=1 builds skip Next's type check; every other build checks types", () => {
  assert.deepEqual(typescriptConfig({ RATEL_PERF_BUILD: "1" }), { ignoreBuildErrors: true });
  assert.deepEqual(typescriptConfig({}), { ignoreBuildErrors: false });
  assert.deepEqual(typescriptConfig({ RATEL_PERF_BUILD: "true" }), { ignoreBuildErrors: false });
});

// The image's build argument (web/Dockerfile): CI sets it where platform-typecheck checks the types.
test("SKIP_TYPECHECK=1 skips Next's type check, and no other value does", () => {
  assert.deepEqual(typescriptConfig({ SKIP_TYPECHECK: "1" }), { ignoreBuildErrors: true });
  for (const value of ["", "0", "true"])
    assert.deepEqual(typescriptConfig({ SKIP_TYPECHECK: value }), { ignoreBuildErrors: false });
});

// web/Dockerfile sets it: an image layer never gives the cache to a later build.
test("BUILD_CACHE=0 writes no Turbopack build cache; every other build does", () => {
  const cache = (env) => nextConfig("experimental", env).turbopackFileSystemCacheForBuild;
  assert.equal(cache({ BUILD_CACHE: "0" }), false);
  for (const value of ["", "1"]) assert.equal(cache({ BUILD_CACHE: value }), true);
});

// web/Dockerfile sets it for the image of the evals, which a small VM builds.
test("SKIP_SOURCE_MAPS=1 makes no source map, and no other value does", () => {
  const maps = (env) => {
    const { turbopackSourceMaps, turbopackInputSourceMaps, serverSourceMaps } = nextConfig(
      "experimental",
      env,
    );
    return [turbopackSourceMaps, turbopackInputSourceMaps, serverSourceMaps];
  };
  assert.deepEqual(maps({ SKIP_SOURCE_MAPS: "1" }), [false, false, false]);
  assert.equal(nextConfig("enablePrerenderSourceMaps", { SKIP_SOURCE_MAPS: "1" }), false);
  for (const value of ["", "true"])
    assert.deepEqual(maps({ SKIP_SOURCE_MAPS: value }), [undefined, undefined, undefined]);
  assert.equal(nextConfig("enablePrerenderSourceMaps", {}), true);
});

test("a ref that has the switch is built with its own next.config.ts", () => {
  const config = spawnSync("git", ["show", "HEAD:web/next.config.ts"], {
    cwd: WEB,
    encoding: "utf8",
  });
  if (config.status === 0 && config.stdout.includes("RATEL_PERF_BUILD"))
    assert.equal(withPerfBuildSwitch(config.stdout), config.stdout);
});
