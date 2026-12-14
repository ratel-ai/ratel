import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { SHELL_TEXT, streamUnderShell } from "@/lib/console/tests/stream-under-shell";

/**
 * The setup wizard sits under the shared console shell (RTL-2072), so the shell streams first.
 * The test streams the real layouts above the page (the model is
 * `lib/views/sandboxes/tests/page-status.test.ts`).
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

test("the setup wizard renders under the console shell", async () => {
  assert.ok(existsSync(PAGE), PAGE);
  const { html, digests } = await streamUnderShell(APP, PAGE, "the setup wizard", {
    projectId: PROJECT_ID,
  });
  assert.deepEqual(digests, []);
  assert.ok(html.includes(SHELL_TEXT) && html.includes("the setup wizard"), html);
});
