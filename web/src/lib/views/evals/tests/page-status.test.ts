import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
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
 * The pages of evals with the flag off and on. They sit under the shared console shell (RTL-2072),
 * so the shell streams first: with the flag off the gated layout's `notFound()` lands after it, a
 * 200 with the console's not-found page and a `noindex` tag (decision soft-404-ok). The test
 * streams the real layouts and loading boundaries above each page.
 */
const APP = fileURLToPath(new URL("../../../../app", import.meta.url));
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const PAGE_TEXT = "the page";
const PAGES = [
  "datasets",
  "datasets/[datasetId]",
  "evals",
  "evals/[evalId]",
  "evals/[evalId]/runs/[runId]",
  "evals/[evalId]/runs/[runId]/trials/[trialId]",
];
/** The old addresses: routes that lead to the new pages, and 404 with the flag off. */
const OLD_ADDRESSES = [
  "evals/new",
  "evals/cases/[caseId]",
  "evals/experiments/[experimentId]",
  "evals/experiments/[experimentId]/compare",
  "evals/experiments/[experimentId]/trials/[trialId]",
];
const EXPERIMENT_ID = "22222222-2222-4222-8222-222222222222";

for (const name of PAGES) {
  test(`with the flag off ${name} is the not-found page under the console shell`, async () => {
    // Forced off: unset is the open-source "turn this on" page, not a 404.
    process.env.FF_EVALS = "0";
    resetConfigForTests();
    const { html, digests } = await streamPage(name);
    assert.ok(html.includes(SKELETON_TEXT), "the shell skeleton streams first: the status is 200");
    assert.ok(!html.includes(PAGE_TEXT), "the page never renders");
    assert.deepEqual(
      digests.map((digest) => digest.endsWith(";404")),
      [true],
    );
  });

  test(`with the flag on ${name} renders under the console shell`, async () => {
    process.env.FF_EVALS = "1";
    resetConfigForTests();
    try {
      const { html, digests } = await streamPage(name);
      assert.deepEqual(digests, []);
      assert.ok(html.includes(SHELL_TEXT) && html.includes(PAGE_TEXT), html);
    } finally {
      delete process.env.FF_EVALS;
      resetConfigForTests();
    }
  });

  test(`with the flag off ${name} itself loads nothing: Next renders it next to its layout`, async () => {
    // Forced off: unset is the open-source "turn this on" page, not a 404.
    process.env.FF_EVALS = "0";
    resetConfigForTests();
    const { default: Page } = (await import(pathToFileURL(findPage(name)).href)) as {
      default: (props: { params: Promise<{ projectId: string }> }) => ReactNode;
    };
    // The page draws its skeleton at once (L5): its Suspense child is what reads.
    await assert.rejects(
      pageContent(
        Page({
          params: Promise.resolve({
            projectId: PROJECT_ID,
            datasetId: EXPERIMENT_ID,
            evalId: EXPERIMENT_ID,
            runId: EXPERIMENT_ID,
            trialId: EXPERIMENT_ID,
          }),
          searchParams: Promise.resolve({}),
        } as never),
      ),
      (error: { digest?: string }) => String(error.digest).endsWith(";404"),
    );
  });
}

for (const name of OLD_ADDRESSES) {
  test(`the old address ${name} is a route: 404 with the flag off, before any read`, async () => {
    assert.ok(!existsSync(join(dirname(findRoute(name)), "page.tsx")), "no page streams first");
    const { GET } = (await import(pathToFileURL(findRoute(name)).href)) as {
      GET: (
        request: Request,
        context: { params: Promise<Record<string, string>> },
      ) => Promise<Response>;
    };
    delete process.env.FF_EVALS;
    resetConfigForTests();
    const answer = await GET(new Request(`https://ratel.example/project/${PROJECT_ID}/${name}`), {
      params: Promise.resolve({
        projectId: PROJECT_ID,
        experimentId: EXPERIMENT_ID,
        trialId: EXPERIMENT_ID,
        caseId: EXPERIMENT_ID,
      }),
    });
    assert.equal(answer.status, 404);
  });
}

function findRoute(name: string): string {
  const route = readdirSync(APP, { recursive: true, encoding: "utf8" }).find((file) =>
    file.endsWith(join("project", "[projectId]", name, "route.ts")),
  );
  assert.ok(route, name);
  return join(APP, route);
}

/** The page streamed under the console shell, with its real layouts. */
function streamPage(name: string) {
  return streamUnderShell(APP, findPage(name), PAGE_TEXT, { projectId: PROJECT_ID });
}

function findPage(name: string): string {
  const page = readdirSync(APP, { recursive: true, encoding: "utf8" }).find((file) =>
    file.endsWith(join("project", "[projectId]", name, "page.tsx")),
  );
  assert.ok(page);
  return join(APP, page);
}
