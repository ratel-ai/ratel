import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const RUN = fileURLToPath(new URL("./run.mjs", import.meta.url));
const pass = (name, body = "") =>
  `import { test } from "node:test";\ntest("${name}", () => { ${body} });`;

test("the unit files share one process, and each isolated file has its own", (t) => {
  const pid = 'console.log("pid", process.pid);';
  const { status, stdout } = shard(t, {
    "src/a.test.mjs": pass("a", pid),
    "src/b.test.mjs": pass("b", pid),
    "src/c.test.mjs": `import "node:http";\n${pass("c", pid)}`,
    "src/d.test.mjs": `import "node:http";\n${pass("d", pid)}`,
  });
  assert.equal(status, 0, stdout);
  assert.equal(new Set(stdout.match(/pid \d+/g)).size, 3);
  assert.deepEqual(
    stdout.match(/time \w+ [\d.]+ \S+/g).map((line) => line.replace(/ [\d.]+ /, " ")),
    [
      "time unit src/a.test.mjs",
      "time unit src/b.test.mjs",
      "time isolated src/c.test.mjs",
      "time isolated src/d.test.mjs",
    ],
  );
});

test("a unit file that leaks global state fails the run, and the next file does not see the leak", (t) => {
  const { status, stdout } = shard(t, {
    "src/a-leaks.test.mjs": pass("a", "process.env.LEAK = '1'; globalThis.fetch = null;"),
    "src/b.test.mjs": pass("b", "if (process.env.LEAK || !fetch) throw new Error('saw the leak');"),
  });
  assert.equal(status, 1);
  assert.match(
    stdout,
    /src\/a-leaks\.test\.mjs leaves global state .*process\.env\.LEAK, globalThis\.fetch/,
  );
  assert.doesNotMatch(stdout, /saw the leak/);
});

test("a file that cleans up in its own after hook does not leak", (t) => {
  const { status, stdout } = shard(t, {
    "src/a.test.mjs": `import { after } from "node:test";
      process.env.OWN = "1";
      after(() => delete process.env.OWN);
      ${pass("a")}`,
  });
  assert.equal(status, 0, stdout);
});

test("the hooks of a unit file run for its own tests only", (t) => {
  const { status, stdout } = shard(t, {
    "src/a.test.mjs": `import { beforeEach } from "node:test";
      beforeEach((t) => console.log("hook of a for", t.name));
      ${pass("a")}`,
    "src/b.test.mjs": pass("b"),
  });
  assert.equal(status, 0, stdout);
  assert.deepEqual(stdout.match(/hook of a for .*/g), ["hook of a for a"]);
});

test("the tests of a unit file start after the whole file has loaded, as in its own process", (t) => {
  const { status, stdout } = shard(t, {
    "src/a.test.mjs": `import { before, test } from "node:test";
      test("reads what the file defines below", () => { if (!later || !ready) throw new Error(); });
      await null;
      const later = 1;
      let ready = false;
      before(() => { ready = true; });`,
  });
  assert.equal(status, 0, stdout);
});

test("a failed test fails the run, in a unit file and in an isolated file", (t) => {
  const broken = pass("broken", "throw new Error('x')");
  assert.equal(shard(t, { "src/a.test.mjs": broken }).status, 1);
  assert.equal(shard(t, { "src/a.test.mjs": `import "node:http";\n${broken}` }).status, 1);
  assert.equal(shard(t, { "src/a.test.mjs": "throw new Error('at load')" }).status, 1);
});

test("a unit file that stops the process fails the run: the files after it did not run", (t) => {
  const { status, stderr } = shard(t, {
    "src/a.test.mjs": pass("a", "process.exit(0);"),
    "src/b.test.mjs": pass("b"),
  });
  assert.equal(status, 1);
  assert.match(stderr, /did not finish:\n.*src\/b\.test\.mjs/s);
});

test("an isolated file that stops its process early fails the run", (t) => {
  const { status, stdout } = shard(t, {
    "src/a.test.mjs": `import "node:http";
      ${pass("first")}
      test("stops the process", () => process.exit(0));
      test("never runs", () => {});`,
  });
  assert.equal(status, 1, stdout);
});

test("a unit file cannot load the embedded Postgres", (t) => {
  const { status, stdout } = shard(t, {
    "src/a.test.mjs": `const name = "@electric-sql/pglite";\nawait import(name);`,
  });
  assert.equal(status, 1);
  assert.match(stdout, /isolated\.json/);
});

test("the shards together run each file one time", (t) => {
  const files = Object.fromEntries(
    [..."abcdefg"].map((name) => [
      `src/${name}.test.mjs`,
      pass(name, `console.log("ran ${name}")`),
    ]),
  );
  const ran = [1, 2, 3].flatMap((index) => shard(t, files, `${index}/3`).stdout.match(/ran \w/g));
  assert.deepEqual(
    ran.sort(),
    [..."abcdefg"].map((name) => `ran ${name}`),
  );
});

test("a long report is complete, up to its last test", (t) => {
  const many = `import { describe, test } from "node:test";
    for (let i = 0; i < 150; i++) describe("s" + i, () => {
      for (let j = 0; j < 15; j++) test("case " + j, () => {});
    });`;
  const files = Object.fromEntries([..."abcdefgh"].map((name) => [`src/${name}.test.mjs`, many]));
  files["src/isolated.test.mjs"] = `import "node:http";\n${many}`;
  const { status, stdout, stderr } = shard(t, files);
  assert.equal(status, 0, stderr);
  assert.equal(stdout.match(/✔ case \d+/g).length, 9 * 150 * 15);
});

// A logger writes to the file descriptor. It must not write into a report line that is half written.
test("a log line that skips the stream of stdout does not damage the report", (t) => {
  const { status, stdout, stderr } = shard(t, {
    "src/a.test.mjs": `import { writeSync } from "node:fs";
      import { describe, test } from "node:test";
      setInterval(() => { try { writeSync(1, "a log line\\n"); } catch {} }, 0).unref();
      for (let i = 0; i < 40; i++) describe("s" + i, { concurrency: 50 }, () => {
        for (let j = 0; j < 100; j++) test("case " + "x".repeat(3000), async () => {
          await new Promise((done) => setTimeout(done, 1));
        });
      });`,
  });
  assert.equal(status, 0, stderr);
  assert.equal(stdout.match(/✔ case/g).length, 4000);
});

function shard(t, files, shard = "1/1") {
  const cwd = mkdtempSync(join(tmpdir(), "test-shards-run-"));
  t.after(() => rmSync(cwd, { recursive: true }));
  const all = {
    "package.json": JSON.stringify({ type: "module", scripts: { test: '"src/**/*.test.mjs"' } }),
    "scripts/test-shards/isolated.json": "{}",
    "scripts/test-shards/timings.json": "{}",
    ...files,
  };
  for (const [file, text] of Object.entries(all)) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), text);
  }
  return spawnSync(process.execPath, [RUN], {
    cwd,
    encoding: "utf8",
    maxBuffer: 2 ** 26,
    env: { PATH: process.env.PATH, TEST_SHARD: shard },
  });
}
