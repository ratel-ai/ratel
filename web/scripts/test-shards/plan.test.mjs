import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { classifyFiles, parseShard, planShards, testFiles, testGlobs } from "./plan.mjs";

test("a shard is an index within a total", () => {
  assert.deepEqual(parseShard("2/6"), { index: 2, total: 6 });
  assert.deepEqual(parseShard(undefined), { index: 1, total: 1 });
  for (const bad of ["0/6", "7/6", "6", "a/b", ""]) assert.throws(() => parseShard(bad), /shard/);
});

test("the globs are those of the test script, so both entries run the same files", () => {
  const script = 'pnpm build && tsx --test "src/lib/**/*.test.ts" "scripts/**/*.test.mjs"';
  assert.deepEqual(testGlobs(script), ["src/lib/**/*.test.ts", "scripts/**/*.test.mjs"]);
  assert.throws(() => testGlobs("tsx --test"), /no test globs/);
});

test("a glob without a file fails", (t) => {
  const cwd = folder(t, { "src/lib/a.test.ts": "" });
  assert.deepEqual(testFiles(cwd, ["src/lib/**/*.test.ts"]), ["src/lib/a.test.ts"]);
  assert.throws(() => testFiles(cwd, ["src/app/**/*.test.ts"]), /src\/app/);
});

test("a file that can boot a database, a server or a process is isolated", (t) => {
  const cwd = folder(t, {
    "src/db/support.ts": 'import { PGlite } from "@electric-sql/pglite";',
    "src/world.ts": 'export { x } from "@/db/support";',
    "src/direct.test.ts": 'import { PGlite } from "@electric-sql/pglite";',
    "src/through.test.ts": 'import { world } from "./world";',
    "src/lazy.test.ts": 'const load = () => import("./world");',
    "src/multi.test.ts": 'import {\n  a,\n  b,\n} from "./world";',
    "src/spawn.test.ts": 'import { spawnSync } from "node:child_process";',
    "src/server.test.ts": 'import { createServer } from "node:http";',
    "src/tests/fake-server.ts": 'import { createServer } from "node:http";',
    "src/driver.test.ts": 'import { drizzle } from "drizzle-orm/pglite";',
    "src/fake.test.ts": 'import { start } from "./tests/fake-server";',
    "src/type.test.ts": 'import type { PGlite } from "@electric-sql/pglite";\nimport "./pure";',
    "src/pure.ts": 'import { execFile } from "node:child_process";',
    "src/listed.test.ts": "",
  });
  const files = testFiles(cwd, ["src/**/*.test.ts"]);
  const reasons = classifyFiles(cwd, files, { "src/listed.test.ts": "sets a global" });
  assert.deepEqual(Object.fromEntries(reasons), {
    "src/direct.test.ts": "database",
    "src/driver.test.ts": "database",
    "src/fake.test.ts": "node:http",
    "src/lazy.test.ts": "database",
    "src/listed.test.ts": "listed: sets a global",
    "src/multi.test.ts": "database",

    "src/server.test.ts": "node:http",
    "src/spawn.test.ts": "node:child_process",
    "src/through.test.ts": "database",
    "src/type.test.ts": undefined,
  });
});

// A module loads one time in a process, so its hooks would be on the first file only.
test("a file that imports a module with hooks is isolated", (t) => {
  const cwd = folder(t, {
    "src/support.ts": 'import { afterEach } from "node:test";\nafterEach(() => {});',
    "src/contract.ts":
      'import { test } from "node:test";\nexport const contract = () => test("x");',
    "src/a.test.ts": 'import { after, test } from "node:test";\nimport "./support";',
    "src/b.test.ts": 'import { after, test } from "node:test";\nimport "./contract";',
  });
  const reasons = classifyFiles(cwd, testFiles(cwd, ["src/**/*.test.ts"]), {});
  assert.deepEqual([...reasons.values()], ["hooks of src/support.ts", undefined]);
});

test("a listed folder isolates each file in it", (t) => {
  const cwd = folder(t, { "src/pool/a.test.ts": "", "src/pool.test.ts": "" });
  const files = testFiles(cwd, ["src/**/*.test.ts"]);
  assert.deepEqual(
    [...classifyFiles(cwd, files, { "src/pool/": "threads" })],
    [
      ["src/pool.test.ts", undefined],
      ["src/pool/a.test.ts", "listed: threads"],
    ],
  );
});

test("a listed file that does not exist fails, so the list stays true", (t) => {
  const cwd = folder(t, { "src/a.test.ts": "" });
  assert.throws(
    () => classifyFiles(cwd, ["src/a.test.ts"], { "src/gone.test.ts": "why" }),
    /src\/gone\.test\.ts/,
  );
});

test("each file is in exactly one shard, and the plan is the same for any input order", () => {
  const files = [...Array(50)].map((_, i) => ({ file: `f${i}`, isolated: i % 3 === 0 }));
  const seconds = Object.fromEntries(files.map(({ file }, i) => [file, (i * 7) % 11]));
  const plan = planShards(files, 6, seconds);
  const all = plan.flatMap(({ unit, isolated }) => [...unit, ...isolated]);
  assert.deepEqual(all.sort(), files.map(({ file }) => file).sort());
  assert.deepEqual(planShards([...files].reverse(), 6, seconds), plan);
});

test("the shards have about the same time, and so do their unit processes", () => {
  const files = [
    ...[...Array(90)].map((_, i) => ({ file: `db${i}`, isolated: true })),
    ...[...Array(200)].map((_, i) => ({ file: `unit${i}`, isolated: false })),
  ];
  const seconds = Object.fromEntries(
    files.map(({ file, isolated }, i) => [file, isolated ? 3 + ((i * 37) % 40) : (i % 9) / 10]),
  );
  const plan = planShards(files, 6, seconds);
  const spread = (values) => Math.max(...values) - Math.min(...values);
  assert.ok(spread(plan.map(({ seconds }) => seconds)) <= 4);
  assert.ok(spread(plan.map(({ unitSeconds }) => unitSeconds)) <= 1);
});

test("unit files run in the order of their names, whatever their times are", () => {
  const files = ["b", "a", "c"].map((file) => ({ file, isolated: false }));
  assert.deepEqual(planShards(files, 1, { a: 1, b: 9, c: 4 })[0].unit, ["a", "b", "c"]);
});

test("the slowest isolated file of a shard starts first", () => {
  const files = ["a", "b", "c"].map((file) => ({ file, isolated: true }));
  assert.deepEqual(planShards(files, 1, { a: 1, b: 9, c: 4 })[0].isolated, ["b", "c", "a"]);
});

test("a file without a time gets the median of its kind", () => {
  const files = [
    ...["a", "b", "c", "new"].map((file) => ({ file, isolated: true })),
    ...["u", "v", "w", "x"].map((file) => ({ file, isolated: false })),
  ];
  const [shard] = planShards(files, 1, { a: 2, b: 10, c: 60, u: 0.1, v: 0.2, w: 5 });
  assert.equal(shard.seconds.toFixed(1), (2 + 10 + 60 + 10 + 0.1 + 0.2 + 5 + 0.2).toFixed(1));
});

function folder(t, files) {
  const cwd = mkdtempSync(join(tmpdir(), "test-shards-"));
  t.after(() => rmSync(cwd, { recursive: true }));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), text);
  }
  return cwd;
}
