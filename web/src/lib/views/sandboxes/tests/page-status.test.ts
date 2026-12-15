import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SHELL_TEXT, streamUnderShell } from "@/lib/console/tests/stream-under-shell";

/**
 * The Sandboxes pages under the shared console shell (RTL-2072): the shell streams first. The
 * test streams the real layouts and loading boundaries above each page.
 */
const APP = fileURLToPath(new URL("../../../../app", import.meta.url));
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const PAGE_TEXT = "the sandbox page";
/** Each page of the Sandboxes area, from the project folder. */
const OLD_ADDRESS = join("sandbox", "route.ts");
const PAGES = [
  join("sandboxes", "page.tsx"),
  join("sandboxes", "[name]", "page.tsx"),
  join("sandboxes", "[name]", "versions", "page.tsx"),
  join("sandboxes", "[name]", "secrets", "page.tsx"),
  join("sandboxes", "[name]", "configuration", "page.tsx"),
];

test("each Sandboxes page renders under the console shell", async () => {
  for (const page of PAGES) {
    const { html, digests } = await streamPage(page);
    assert.deepEqual(digests, [], page);
    assert.ok(html.includes(SHELL_TEXT) && html.includes(PAGE_TEXT), page);
  }
});

test("the old address of the sandbox page answers 307 to the Sandboxes list", async () => {
  const { GET } = (await import(pathToFileURL(findPage(OLD_ADDRESS)).href)) as {
    GET: (
      request: Request,
      context: { params: Promise<{ projectId: string }> },
    ) => Promise<Response>;
  };
  const call = () =>
    GET(new Request(`https://ratel.example/project/${PROJECT_ID}/sandbox`), {
      params: Promise.resolve({ projectId: PROJECT_ID }),
    });
  const answer = await call();
  assert.equal(answer.status, 307);
  assert.equal(
    answer.headers.get("location"),
    `https://ratel.example/project/${PROJECT_ID}/sandboxes`,
  );
});

function streamPage(page: string) {
  return streamUnderShell(APP, findPage(page), PAGE_TEXT, { projectId: PROJECT_ID });
}

function findPage(page: string): string {
  const found = readdirSync(APP, { recursive: true, encoding: "utf8" }).find((file) =>
    file.endsWith(join("project", "[projectId]", page)),
  );
  assert.ok(found, page);
  return join(APP, found);
}
