import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createElement, type ReactNode, Suspense } from "react";
import { renderToReadableStream } from "react-dom/server.edge";
import { resetConfigForTests } from "@/config";

/**
 * The HTTP status of the setup wizard with `githubRepositories` off. Next answers 404 only when
 * `notFound()` runs before the first byte streams, so the test streams the real layouts above
 * the page (the model is `lib/views/sandboxes/tests/page-status.test.ts`).
 */
const APP = fileURLToPath(new URL("../../../../app", import.meta.url));
const PAGE = join(
  APP,
  "(repositories)",
  "project",
  "[projectId]",
  "settings",
  "repositories",
  "setup",
  "page.tsx",
);
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";

type Layout = (props: {
  children: ReactNode;
  params: Promise<{ projectId: string }>;
}) => ReactNode | Promise<ReactNode>;

test("with the flag off the setup wizard answers 404: nothing streams before the flag is read", async () => {
  assert.ok(existsSync(PAGE), PAGE);
  // Forced off: unset is the open-source "turn this on" page, not a 404.
  process.env.FF_GITHUB_REPOSITORIES = "0";
  resetConfigForTests();
  let tree: ReactNode = "the setup wizard";
  for (const folder of foldersAbove(dirname(PAGE))) {
    if (existsSync(join(folder, "loading.tsx"))) {
      tree = createElement(Suspense, { fallback: "loading" }, tree);
    }
    const layout = join(folder, "layout.tsx");
    if (folder === APP || !existsSync(layout)) continue;
    const { default: Layout } = (await import(pathToFileURL(layout).href)) as { default: Layout };
    tree = createElement(
      Layout as never,
      { params: Promise.resolve({ projectId: PROJECT_ID }) },
      tree,
    );
  }
  const error = await renderToReadableStream(tree, {
    onError: (reason) => (reason as { digest?: string }).digest,
  }).then(
    () => null,
    (reason: { digest?: string }) => reason,
  );
  assert.ok(error, "bytes were sent before the not-found, so the status is 200");
  if (!error.digest) throw error;
  assert.match(String(error.digest), /;404$/);
});

/** From the folder of the page up to the app folder. */
function foldersAbove(folder: string): string[] {
  return relative(APP, folder) === "" ? [folder] : [folder, ...foldersAbove(dirname(folder))];
}
