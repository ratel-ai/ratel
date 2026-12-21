import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ReactNode } from "react";
import { resetConfigForTests } from "@/config";
import { pageContent } from "@/lib/console/tests/page-content";
import {
  SHELL_TEXT,
  SKELETON_TEXT,
  streamUnderShell,
} from "@/lib/console/tests/stream-under-shell";

/**
 * The Sandboxes pages with the flag off and on. They sit under the shared console shell
 * (RTL-2072), so the shell streams first: with the flag off the gated layout's `notFound()` lands
 * after it, a 200 with the console's not-found page and a `noindex` tag (decision soft-404-ok).
 * The test streams the real layouts and loading boundaries above each page.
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

test("with the flag off each Sandboxes page is the not-found page under the console shell", async () => {
  // Forced off: unset is the open-source "turn this on" page, not a 404.
  process.env.FF_EVALS = "0";
  resetConfigForTests();
  for (const page of PAGES) {
    const { html, digests } = await streamPage(page);
    assert.ok(html.includes(SKELETON_TEXT), `${page}: the shell skeleton streams first`);
    assert.ok(!html.includes(PAGE_TEXT), `${page}: the page never renders`);
    assert.deepEqual(
      digests.map((digest) => digest.endsWith(";404")),
      [true],
      page,
    );
  }
});

test("with the flag on each Sandboxes page renders under the console shell", async () => {
  process.env.FF_EVALS = "1";
  resetConfigForTests();
  try {
    for (const page of PAGES) {
      const { html, digests } = await streamPage(page);
      assert.deepEqual(digests, [], page);
      assert.ok(html.includes(SHELL_TEXT) && html.includes(PAGE_TEXT), page);
    }
  } finally {
    delete process.env.FF_EVALS;
    resetConfigForTests();
  }
});

test("with the flag off each Sandboxes page itself loads nothing: Next renders it next to its layout", async () => {
  // Forced off: unset is the open-source "turn this on" page, not a 404.
  process.env.FF_EVALS = "0";
  resetConfigForTests();
  for (const page of PAGES) {
    const { default: Page } = (await import(pathToFileURL(findPage(page)).href)) as {
      default: (props: {
        params: Promise<{ projectId: string; name: string }>;
        searchParams: Promise<Record<string, string>>;
      }) => ReactNode;
    };
    // The page draws its header at once; its Suspense child reads and shows the notice as its body.
    await assert.rejects(
      pageContent(
        Page({
          params: Promise.resolve({ projectId: PROJECT_ID, name: "support-demo" }),
          searchParams: Promise.resolve({}),
        }),
      ),
      (error: { digest?: string }) => String(error.digest).endsWith(";404"),
      page,
    );
  }
});

test("the old address of the sandbox page answers 307 to the Sandboxes list, and 404 with the flag off", async () => {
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
  // Forced off: unset is the open-source "turn this on" page, not a 404.
  process.env.FF_EVALS = "0";
  resetConfigForTests();
  assert.equal((await call()).status, 404);
  process.env.FF_EVALS = "1";
  resetConfigForTests();
  try {
    const answer = await call();
    assert.equal(answer.status, 307);
    // Relative: behind a proxy the request URL names the container, not the public origin.
    assert.equal(answer.headers.get("location"), `/project/${PROJECT_ID}/sandboxes`);
  } finally {
    delete process.env.FF_EVALS;
    resetConfigForTests();
  }
});

test("left unset on an open-source install, each Sandboxes page says what to set, and loads nothing", async () => {
  const { FeatureOffNotice } = await import("@/components/console/shell/FeatureOff");
  delete process.env.FF_EVALS;
  resetConfigForTests();
  for (const page of PAGES) {
    const { default: Page } = (await import(pathToFileURL(findPage(page)).href)) as {
      default: (props: {
        params: Promise<{ projectId: string; name: string }>;
        searchParams: Promise<Record<string, string>>;
      }) => ReactNode;
    };
    // The page draws its header at once; its Suspense child reads and shows the notice as its body.
    const shown = (await pageContent(
      Page({
        params: Promise.resolve({ projectId: PROJECT_ID, name: "support-demo" }),
        searchParams: Promise.resolve({}),
      }),
    )) as { type?: unknown; props?: { flag?: string } };
    assert.equal(shown?.type, FeatureOffNotice, page);
    assert.equal(shown?.props?.flag, "evals", page);
  }
});

/** The page streamed under the console shell, with its real layouts. */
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
