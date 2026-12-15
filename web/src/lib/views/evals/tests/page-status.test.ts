import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SHELL_TEXT, streamUnderShell } from "@/lib/console/tests/stream-under-shell";

/**
 * The pages of evals under the shared console shell (RTL-2072): the shell streams first. The test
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
/** The old addresses: routes that lead to the new pages, and 404 for a person who is no member. */
const OLD_ADDRESSES = [
  "evals/new",
  "evals/cases/[caseId]",
  "evals/experiments/[experimentId]",
  "evals/experiments/[experimentId]/compare",
  "evals/experiments/[experimentId]/trials/[trialId]",
];
const EXPERIMENT_ID = "22222222-2222-4222-8222-222222222222";

for (const name of PAGES) {
  test(`${name} renders under the console shell`, async () => {
    const { html, digests } = await streamPage(name);
    assert.deepEqual(digests, []);
    assert.ok(html.includes(SHELL_TEXT) && html.includes(PAGE_TEXT), html);
  });
}

for (const name of OLD_ADDRESSES) {
  test(`the old address ${name} is a route: 404 for a person who is no member`, async () => {
    assert.ok(!existsSync(join(dirname(findRoute(name)), "page.tsx")), "no page streams first");
    const { GET } = (await import(pathToFileURL(findRoute(name)).href)) as {
      GET: (
        request: Request,
        context: { params: Promise<Record<string, string>> },
      ) => Promise<Response>;
    };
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
