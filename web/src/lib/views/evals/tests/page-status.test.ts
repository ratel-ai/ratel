import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createElement, type ReactNode, Suspense } from "react";
import { renderToReadableStream } from "react-dom/server.edge";
import { resetConfigForTests } from "@/config";

/**
 * The HTTP status of the pages of evals. Next commits to 200 when the first bytes of a page stream,
 * and answers 404 only when `notFound()` runs before that. So the test streams the real layouts and
 * loading boundaries above the page: the stream must break before its first byte.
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

type Layout = (props: {
  children: ReactNode;
  params: Promise<{ projectId: string }>;
}) => ReactNode | Promise<ReactNode>;

for (const name of PAGES) {
  test(`with the flag off ${name} answers 404: nothing streams before the flag is read`, async () => {
    // Forced off: unset is the open-source "turn this on" page, not a 404.
    process.env.FF_EVALS = "0";
    resetConfigForTests();
    const error = await streamPage(name).then(
      () => null,
      (reason: { digest?: string }) => reason,
    );
    assert.ok(error, "bytes were sent before the not-found, so the status is 200");
    if (!error.digest) throw error;
    assert.match(String(error.digest), /;404$/);
  });

  test(`with the flag off ${name} itself loads nothing: Next renders it next to its layout`, async () => {
    // Forced off: unset is the open-source "turn this on" page, not a 404.
    process.env.FF_EVALS = "0";
    resetConfigForTests();
    const { default: Page } = (await import(pathToFileURL(findPage(name)).href)) as {
      default: (props: { params: Promise<{ projectId: string }> }) => Promise<ReactNode>;
    };
    await assert.rejects(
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

/** The stream of the page inside its layouts. Rejects when no byte was sent before an error. */
async function streamPage(name: string) {
  let tree: ReactNode = PAGE_TEXT;
  for (const folder of foldersAbove(dirname(findPage(name)))) {
    if (existsSync(join(folder, "loading.tsx"))) {
      tree = createElement(Suspense, { fallback: "loading" }, tree);
    }
    const layout = join(folder, "layout.tsx");
    // The root layout is the html document of every page.
    if (folder === APP || !existsSync(layout)) continue;
    const { default: Layout } = (await import(pathToFileURL(layout).href)) as { default: Layout };
    const params = Promise.resolve({ projectId: PROJECT_ID });
    tree = createElement(Layout as never, { params }, tree);
  }
  return renderToReadableStream(tree, {
    onError: (error) => (error as { digest?: string }).digest,
  });
}

function findPage(name: string): string {
  const page = readdirSync(APP, { recursive: true, encoding: "utf8" }).find((file) =>
    file.endsWith(join("project", "[projectId]", name, "page.tsx")),
  );
  assert.ok(page);
  return join(APP, page);
}

/** From the folder of the page up to the app folder. */
function foldersAbove(folder: string): string[] {
  return relative(APP, folder) === "" ? [folder] : [folder, ...foldersAbove(dirname(folder))];
}
