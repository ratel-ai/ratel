import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, it } from "node:test";

/**
 * The open-source console links only to docs that apply to a self-hosted install. Pages under
 * the Cloud docs (`/docs/cloud/`) describe a hosted product a self-hoster does not have, so no
 * file the open-source console renders, or the code under `lib` that feeds it, may link to one.
 * Test files are skipped, and so are the edition routes that `scripts/link-ee.mjs` copies into
 * `app/(ee)`, which are not open source.
 */

const SRC = resolve(import.meta.dirname, "../..");
const SCANNED = ["components", "app", "lib"] as const;
const SKIPPED_DIRS = new Set(["node_modules", "(ee)"]);
const RENDERED = /\.(tsx|ts|mdx?)$/;
const TEST_FILE = /\.test\.(tsx|ts)$/;
const CLOUD_DOCS = /\/docs\/cloud\//;

function* sourceFiles(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) yield* sourceFiles(join(dir, entry.name));
    } else if (RENDERED.test(entry.name) && !TEST_FILE.test(entry.name)) {
      yield join(dir, entry.name);
    }
  }
}

function cloudDocsLinks(root: string = SRC): string[] {
  const hits: string[] = [];
  for (const folder of SCANNED) {
    for (const file of sourceFiles(join(root, folder))) {
      readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, i) => {
          if (CLOUD_DOCS.test(line)) hits.push(`${relative(root, file)}:${i + 1}`);
        });
    }
  }
  return hits;
}

describe("open-source console docs links", () => {
  it("links to no Cloud-only docs page", () => {
    assert.deepEqual(cloudDocsLinks(), []);
  });
});
