import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const REPORT = fileURLToPath(new URL("./nightly-report.mjs", import.meta.url));
const ok = { files: 10, failed: [] };
const FAILED = {
  files: 10,
  failed: [
    { file: "src/lane.test.ts", lane: true, cases: ["one", "suite › two"] },
    { file: "src/main.test.ts", lane: false, cases: [] },
  ],
};
const coverage = (ran) => [{ file: "src/lib/ingest/a.ts", form: "1", lines: [1, 2, 3], ran }];

test("a green night writes the coverage of all the shards, and no issue", (t) => {
  const { status, stdout, calls, out } = report(t, {
    "result-1": ok,
    "result-2": ok,
    "coverage-1": coverage("100"),
    "coverage-2": coverage("010"),
  });
  assert.equal(status, 0);
  assert.deepEqual(calls, []);
  assert.match(stdout, /20 test files passed/);
  assert.match(out("coverage.md"), /\| ingest \| 1 \| 3 \| 2 \| 66\.7 \|/);
  assert.deepEqual(JSON.parse(out("coverage.json")), {
    "src/lib/ingest/a.ts": { lines: [1, 2, 3], covered: [1, 2] },
  });
});

test("a failed test opens one issue, with the suite of its file", (t) => {
  const { status, calls } = report(
    t,
    { "result-1": FAILED, "result-2": ok },
    { result: "failure" },
  );
  assert.equal(status, 0);
  assert.equal(calls.length, 2);
  assert.match(calls[0], /^issue list .*--app github-actions/);
  assert.match(calls[1], /^issue create --title Nightly tests fail --body-file -\n/);
  assert.match(calls[1], /https:\/\/run\/1/);
  assert.match(
    calls[1],
    /- `src\/lane\.test\.ts` \(nightly lane\)\n {2}- `one`\n {2}- `suite › two`\n/,
  );
  assert.match(calls[1], /- `src\/main\.test\.ts` \(main suite\)\n/);
});

test("the next failed night comments on the open issue", (t) => {
  const open = [
    { number: 7, title: "Nightly tests fail on my laptop" },
    { number: 8, title: "Nightly tests fail" },
  ];
  const { calls } = report(t, { "result-1": FAILED, "result-2": ok }, { result: "failure", open });
  assert.equal(calls.length, 2);
  assert.match(calls[1], /^issue comment 8 --body-file -\n/);
});

// A job that runs out of time or is cancelled writes no result. Silence must not look green.
for (const result of ["failure", "cancelled"]) {
  test(`a shard without a result is reported, when the job ended as ${result}`, (t) => {
    const { calls, stdout } = report(
      t,
      { "result-2": ok, "coverage-2": coverage("010") },
      { result },
    );
    assert.match(calls[1], /Shard 1 of 2 did not finish/);
    assert.match(stdout, /coverage is not complete/i);
  });
}

test("a failed job is reported when each shard has a green result", (t) => {
  const { calls } = report(t, { "result-1": ok, "result-2": ok }, { result: "failure" });
  assert.match(calls[1], /the test jobs ended as `failure`/i);
});

test("without --issue it prints the report and calls no GitHub command", (t) => {
  const { calls, stdout } = report(
    t,
    { "result-1": FAILED, "result-2": ok },
    { result: "failure", issue: false },
  );
  assert.deepEqual(calls, []);
  assert.match(stdout, /src\/lane\.test\.ts/);
});

test("a GitHub command that fails makes the job fail", (t) => {
  const { status } = report(
    t,
    { "result-1": FAILED, "result-2": ok },
    { result: "failure", gh: "exit 1" },
  );
  assert.equal(status, 1);
});

/** Run the report with a `gh` that writes its arguments and its input to a file. */
function report(t, files, { result = "success", open = [], issue = true, gh } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "nightly-report-"));
  t.after(() => rmSync(dir, { recursive: true }));
  for (const name of ["bin", "in"]) mkdirSync(join(dir, name));
  for (const [name, data] of Object.entries(files)) {
    writeFileSync(join(dir, "in", `${name}.json`), JSON.stringify(data));
  }
  const log = join(dir, "calls");
  const fake = join(dir, "bin", "gh");
  writeFileSync(
    fake,
    `#!/bin/bash
${gh ?? ""}
if [ "$2" = list ]; then echo "$*" >> "${log}"; echo '${JSON.stringify(open)}'
else { echo "$*"; cat; } >> "${log}"; fi
printf '\\0' >> "${log}"
`,
  );
  chmodSync(fake, 0o755);
  const { status, stdout } = spawnSync(
    process.execPath,
    [REPORT, join(dir, "in"), "2", join(dir, "out"), ...(issue ? ["--issue"] : [])],
    {
      encoding: "utf8",
      env: {
        PATH: [join(dir, "bin"), dirname(process.execPath), process.env.PATH].join(delimiter),
        TEST_RESULT: result,
        RUN_URL: "https://run/1",
      },
    },
  );
  return {
    status,
    stdout,
    calls: existsSync(log) ? readFileSync(log, "utf8").split("\0").slice(0, -1) : [],
    out: (name) => readFileSync(join(dir, "out", name), "utf8"),
  };
}
