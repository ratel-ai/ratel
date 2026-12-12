import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { resetConfigForTests } from "@/config";
import {
  SHELL_TEXT,
  SKELETON_TEXT,
  streamUnderShell,
} from "@/lib/console/tests/stream-under-shell";

/**
 * The setup wizard with `githubRepositories` off. It sits under the shared console shell
 * (RTL-2072), so the shell streams first: the gated layout's `notFound()` lands after it, a 200
 * with the console's not-found page and a `noindex` tag (decision soft-404-ok). The test streams
 * the real layouts above the page (the model is `lib/views/sandboxes/tests/page-status.test.ts`).
 */
const APP = fileURLToPath(new URL("../../../../app", import.meta.url));
const PAGE = join(
  APP,
  "(console)",
  "(repositories-gate)",
  "project",
  "[projectId]",
  "settings",
  "repositories",
  "setup",
  "page.tsx",
);
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";

test("with the flag off the setup wizard is the not-found page under the console shell", async () => {
  assert.ok(existsSync(PAGE), PAGE);
  // Forced off: unset is the open-source "turn this on" page, not a 404.
  process.env.FF_GITHUB_REPOSITORIES = "0";
  resetConfigForTests();
  const { html, digests } = await streamUnderShell(APP, PAGE, "the setup wizard", {
    projectId: PROJECT_ID,
  });
  assert.ok(html.includes(SKELETON_TEXT), "the shell skeleton streams first: the status is 200");
  assert.ok(!html.includes("the setup wizard"), "the page never renders");
  assert.deepEqual(
    digests.map((digest) => digest.endsWith(";404")),
    [true],
  );
});

test("with the flag on the setup wizard renders under the console shell", async () => {
  process.env.FF_GITHUB_REPOSITORIES = "1";
  resetConfigForTests();
  try {
    const { html, digests } = await streamUnderShell(APP, PAGE, "the setup wizard", {
      projectId: PROJECT_ID,
    });
    assert.deepEqual(digests, []);
    assert.ok(html.includes(SHELL_TEXT) && html.includes("the setup wizard"), html);
  } finally {
    delete process.env.FF_GITHUB_REPOSITORIES;
    resetConfigForTests();
  }
});
