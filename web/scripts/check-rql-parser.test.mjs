import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./check-rql-parser.mjs", import.meta.url));
const WEB = fileURLToPath(new URL("..", import.meta.url));

/** Run with a plain environment: a test runner's loader (tsx) resolves packages on its own. */
function check(folder) {
  return spawnSync(process.execPath, [SCRIPT, folder], {
    encoding: "utf8",
    timeout: 60_000,
    env: { PATH: process.env.PATH ?? "" },
  });
}

test("a folder with the parser package starts a worker that parses one RQL query", () => {
  const run = check(WEB);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^rql parser ok: started in \d+ ms, parsed 1 statement$/m);
});

test("a folder without the parser package fails, with the reason", () => {
  const empty = mkdtempSync(join(tmpdir(), "rql-parser-"));
  try {
    const run = check(empty);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /pgsql-ast-parser is not installed/);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});
