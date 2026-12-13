import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const PRELOAD = fileURLToPath(new URL("./report-before-exit.mjs", import.meta.url));
// Only these: the outer runner's NODE_TEST_CONTEXT would make an inner runner one of its test files.
const ENV = { PATH: process.env.PATH, NODE_OPTIONS: `--import=${PRELOAD}` };

// A busy runner reads a report late. The first test fills the pipe, so the report of the last tests is
// still in the memory of the test process when they have ended. Only then does the reader start.
test("each test of a file is in the report when the runner reads it late", async (t) => {
  const cwd = fixture(
    t,
    `import { after } from "node:test";
     import { setImmediate } from "node:timers/promises";
     test("fills the pipe", async () => {
       while (process.stdout.writableLength === 0) {
         process.stdout.write("x".repeat(1000));
         await setImmediate();
       }
     });
     for (let i = 0; i < 10; i++) test("case " + i + " ", () => {});
     after(() => console.error("tests ended"));`,
  );
  const child = spawn(process.execPath, ["--test-force-exit", "a.test.mjs"], {
    cwd,
    env: { ...ENV, NODE_TEST_CONTEXT: "child-v8" },
  });
  await once(child.stderr, "data");
  const [report, [status]] = await Promise.all([text(child.stdout), once(child, "close")]);
  assert.equal(status, 0);
  assert.equal(new Set(report.match(/case \d+ /g)).size, 10);
  assert.match(report, /test:summary/); // the last event of a report
});

test("a file that ends before all its tests report fails the run, and the run says why", (t) => {
  const { status, stdout } = runner(
    t,
    `test("first", () => {});
     test("stops the process", () => process.exit(0));
     test("never runs", () => {});`,
  );
  assert.equal(status, 1);
  assert.match(stdout, /ended before all its tests reported/);
});

test("a failed test still fails the run", (t) => {
  const { status, stdout } = runner(t, `test("broken", () => { throw new Error("x"); });`);
  assert.equal(status, 1);
  assert.match(stdout, /^ℹ fail 1$/m);
});

// Node gives a test process the exit code 1 for an error that comes after the end of a test, and marks
// no test as failed. With the exit code 0, the run failed with "fail 0" and no file was named.
test("a file with an error after the end of its tests keeps its exit code, so the run names the file", (t) => {
  const { status, stdout } = runner(
    t,
    `import { EventEmitter } from "node:events";
     import { after, describe } from "node:test";
     describe("suite", () => {
       // The error comes while the hook waits, as that of a closed connection in a teardown.
       after(() => new Promise((resolve) => process.once("uncaughtException", resolve)));
       test("leaves a connection", () => {
         const connection = new EventEmitter();
         setImmediate(() => connection.emit("error", new Error("connection terminated")));
       });
     });`,
  );
  assert.equal(status, 1);
  assert.match(stdout, /generated asynchronous activity after the test ended/);
  assert.match(stdout, /^✖ a\.test\.mjs /m);
  assert.match(stdout, /^ℹ fail 1$/m);
});

test("the exit code that a test file sets is kept", async (t) => {
  const cwd = fixture(t, `test("sets the exit code", () => { process.exitCode = 7; });`);
  const child = spawn(process.execPath, ["--test-force-exit", "a.test.mjs"], {
    cwd,
    env: { ...ENV, NODE_TEST_CONTEXT: "child-v8" },
  });
  child.stdout.resume();
  const [status] = await once(child, "close");
  assert.equal(status, 7);
});

test("a process or a thread that a test starts is not changed", (t) => {
  const { status, stdout } = runner(
    t,
    `import assert from "node:assert/strict";
     import { execFileSync } from "node:child_process";
     import { Worker } from "node:worker_threads";
     test("child", () => {
       assert.equal(String(execFileSync(process.execPath, ["-e", "console.log(1); process.exit(0)"])), "1\\n");
     });
     test("thread", async () => {
       const worker = new Worker("process.exit(0)", { eval: true });
       assert.equal(await new Promise((done) => worker.on("exit", done)), 0);
     });`,
  );
  assert.equal(status, 0, stdout);
  assert.match(stdout, /^ℹ tests 2$/m);
});

function runner(t, body) {
  return spawnSync(process.execPath, ["--test", "--test-force-exit", "a.test.mjs"], {
    cwd: fixture(t, body),
    encoding: "utf8",
    env: ENV,
  });
}

function fixture(t, body) {
  const cwd = mkdtempSync(join(tmpdir(), "report-before-exit-"));
  t.after(() => rmSync(cwd, { recursive: true }));
  writeFileSync(join(cwd, "a.test.mjs"), `import { test } from "node:test";\n${body}`);
  return cwd;
}
