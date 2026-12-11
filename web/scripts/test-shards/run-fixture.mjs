/** A small package whose tests `run.mjs` runs, for the tests of the runner. */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const RUN = fileURLToPath(new URL("./run.mjs", import.meta.url));

export const pass = (name, body = "") =>
  `import { test } from "node:test";\ntest("${name}", () => { ${body} });`;

export function shard(t, files, { env = {}, args = [], execArgv = [] } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "test-shards-run-"));
  t.after(() => rmSync(cwd, { recursive: true }));
  const all = {
    "package.json": JSON.stringify({ type: "module", scripts: { test: '"src/**/*.test.mjs"' } }),
    "scripts/test-shards/isolated.json": "{}",
    "scripts/test-shards/nightly.json": "{}",
    "scripts/test-shards/slow-files.json": "{}",
    "scripts/test-shards/timings.json": "{}",
    ...files,
  };
  for (const [file, text] of Object.entries(all)) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), text);
  }
  return spawnSync(process.execPath, [...execArgv, RUN, ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 2 ** 26,
    env: { PATH: process.env.PATH, TEST_SHARD: "1/1", ...env },
  });
}
