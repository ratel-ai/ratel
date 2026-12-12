import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { coveredLines } from "./coverage.mjs";
import { pass, shard } from "./run-fixture.mjs";

const LANE = "scripts/test-shards/nightly.json";
const SLOW = "scripts/test-shards/slow-files.json";
const FILES = {
  "src/fast.test.mjs": pass("fast", 'console.log("ran fast")'),
  "src/lane.test.mjs": pass("in the lane", 'console.log("ran lane")'),
  [LANE]: JSON.stringify({ "src/lane.test.mjs": { since: "2026-12-11", why: "slow" } }),
};
const ran = ({ stdout }) => stdout.match(/ran \w+/g);

test("a pull request run leaves the nightly lane out, and a named file still runs", (t) => {
  const main = shard(t, FILES);
  assert.equal(main.status, 0, main.stderr);
  assert.deepEqual(ran(main), ["ran fast"]);
  assert.match(main.stdout, /1 file in the nightly lane/);
  assert.deepEqual(ran(shard(t, FILES, { args: ["src/lane.test.mjs"] })), ["ran lane"]);
});

test("a lane entry that names no test file fails the run", (t) => {
  const { status, stderr } = shard(t, { ...FILES, [LANE]: '{"src/gone.test.mjs":{}}' });
  assert.equal(status, 1);
  assert.match(stderr, /nightly\.json names no test file:\nsrc\/gone\.test\.mjs/);
});

test("a run fails when a file or a case is above its limit, and says what to do", (t) => {
  const limits = { [SLOW]: JSON.stringify({ "src/fast*": { file: 0, case: 0 } }) };
  const { status, stderr } = shard(t, { ...FILES, ...limits });
  assert.equal(status, 1);
  assert.match(stderr, /src\/fast\.test\.mjs: [\d.]+ s, the limit is 0 s/);
  assert.match(stderr, /src\/fast\.test\.mjs › fast: [\d.]+ s, the limit is 0 s/);
  assert.match(stderr, /nightly lane/);
});

test("a slow file in the nightly lane fails no run", (t) => {
  const limits = { [SLOW]: JSON.stringify({ "src/lane*": { file: 0, case: 0 } }) };
  const { status, stderr } = shard(t, { ...FILES, ...limits }, { args: ["src/lane.test.mjs"] });
  assert.equal(status, 0, stderr);
});

// A split of a slow file must not fail because the old name is still in the list.
test("a limit that is for no file is reported, and the run passes", (t) => {
  const limits = { [SLOW]: JSON.stringify({ "src/gone*": { file: 90 } }) };
  const { status, stdout } = shard(t, { ...FILES, ...limits });
  assert.equal(status, 0);
  assert.match(stdout, /slow-files\.json: no file for src\/gone\*/);
});

test("a nightly run has both suites, no limits, the failures and the coverage", (t) => {
  const out = mkdtempSync(join(tmpdir(), "nightly-"));
  t.after(() => rmSync(out, { recursive: true }));
  const { status, stdout } = shard(
    t,
    {
      "src/lib/area/code.ts": "export const one = (): number => 1;\nexport const two = () => 2;\n",
      "src/unit.test.mjs": `import { one } from "./lib/area/code.ts";\n${pass("unit", "one()")}`,
      "src/lane.test.mjs": `import "node:http";\nimport { two } from "./lib/area/code.ts";\n${pass("broken", "two(); throw new Error('x')")}`,
      [LANE]: FILES[LANE],
      [SLOW]: JSON.stringify({ "src/unit*": { file: 0, case: 0 } }),
    },
    { env: { TEST_NIGHTLY_DIR: out }, execArgv: ["--import", import.meta.resolve("tsx")] },
  );
  assert.equal(status, 1, stdout);
  assert.deepEqual(readdirSync(out).sort(), ["coverage-1.json", "result-1.json"]);
  const read = (name) => JSON.parse(readFileSync(join(out, name), "utf8"));
  assert.deepEqual(read("result-1.json"), {
    files: 2,
    failed: [{ file: "src/lane.test.mjs", lane: true, cases: ["broken"] }],
  });
  assert.deepEqual(coveredLines([read("coverage-1.json")]), {
    "src/lib/area/code.ts": { lines: [1, 2], covered: [1, 2] },
  });
});
