/**
 * The process that runs all the unit files of a shard, one after the other. `run.mjs` starts it as
 * one of its test files and names the unit files in a JSON file.
 *
 * Each file is one test, and the tests and the hooks of the file are in a suite inside it, so a hook
 * stays in its file. The test of a file fails when the file leaves the global state changed. The old
 * state is put back first, so one leak is one failure.
 */
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import { after, describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { captureGlobalState, restoreLeaks } from "./global-state.mjs";

const files = JSON.parse(readFileSync(process.env.TEST_SHARDS_UNIT_FILES, "utf8"));
delete process.env.TEST_SHARDS_UNIT_FILES;

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("@electric-sql/pglite")) {
      throw new Error(
        "A unit file loaded the embedded Postgres. Add the file to scripts/test-shards/isolated.json.",
      );
    }
    return next(specifier, context);
  },
});

for (const file of files) {
  test(file, (t) => {
    const before = captureGlobalState();
    t.after(() => failOnLeaks(file, restoreLeaks(before)));
    // A suite starts its tests after the import has ended, as a file in its own process does.
    describe("file", async () => {
      await import(pathToFileURL(resolve(file)).href);
    });
  });
}

// `--test-force-exit` calls `process.exit` after the last test, although the end of a long report is
// still in the buffer of stdout. The exit waits for the write of that buffer.
after(() => {
  const { exit } = process;
  process.exit = (code) => process.stdout.write("", () => exit(code));
});

function failOnLeaks(file, leaks) {
  if (leaks.length === 0) return;
  throw new Error(
    `${file} leaves global state that the next file sees: ${leaks.join(", ")}.\n` +
      "Put the old state back in the test. If that is not possible, add the file to " +
      "scripts/test-shards/isolated.json with the reason.",
  );
}
