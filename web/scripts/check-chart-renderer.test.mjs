import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./check-chart-renderer.mjs", import.meta.url));
const WEB = fileURLToPath(new URL("..", import.meta.url));

/** Run with a plain environment: a test runner's loader (tsx) resolves packages on its own. */
function check(folder) {
  return spawnSync(process.execPath, [SCRIPT, folder], {
    encoding: "utf8",
    timeout: 60_000,
    env: { PATH: process.env.PATH ?? "" },
  });
}

test("the chart renderer loads and draws text with the fonts of the brand", () => {
  const result = check(WEB);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^chart renderer ok: \d+ bytes of PNG with text\n$/);
});

test("a folder without the renderer or the fonts fails", () => {
  const empty = mkdtempSync(join(tmpdir(), "chart-renderer-"));
  try {
    const result = check(empty);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^chart renderer check failed: /);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});
