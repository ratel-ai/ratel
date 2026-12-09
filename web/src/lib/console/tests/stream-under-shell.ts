import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { createElement, type ReactNode, Suspense } from "react";
import { renderToReadableStream } from "react-dom/server.edge";

type Layout = (props: {
  children: ReactNode;
  params: Promise<{ projectId: string }>;
}) => ReactNode | Promise<ReactNode>;

/** What the stand-in shell writes once it and the page below it resolve. */
export const SHELL_TEXT = "the console shell";
/** The console layout's Suspense fallback: what a hard load streams first. */
export const SKELETON_TEXT = "the shell skeleton";

/**
 * Streams a page inside the real layouts and loading boundaries above it, up to the app folder,
 * as Next nests them. The console layout is the one stand-in: it is a Suspense boundary around
 * the frame, and the frame needs a session, so here the boundary wraps a plain shell that writes
 * `SHELL_TEXT`. The page must be under `(console)`: a page outside it has no shared shell.
 *
 * Resolves with the HTML and the digests of the errors thrown while it streamed. A `notFound()`
 * under the shell shows as a digest ending `;404` after the shell skeleton was sent: the status
 * is 200 and Next writes a `noindex` robots tag in its place (`app/streamed-status.test.ts`).
 * Rejects only when the stream breaks before its first byte, which no page under the shell does.
 */
export async function streamUnderShell(
  app: string,
  page: string,
  pageText: ReactNode,
  params: Record<string, string>,
): Promise<{ html: string; digests: string[] }> {
  const consoleLayout = join(app, "(console)", "layout.tsx");
  let tree: ReactNode = pageText;
  let underShell = false;
  for (const folder of foldersAbove(app, dirname(page))) {
    if (existsSync(join(folder, "loading.tsx"))) {
      tree = createElement(Suspense, { fallback: "loading" }, tree);
    }
    const layout = join(folder, "layout.tsx");
    // The root layout is the html document of every page.
    if (folder === app || !existsSync(layout)) continue;
    if (layout === consoleLayout) {
      underShell = true;
      tree = createElement(Suspense, { fallback: SKELETON_TEXT }, SHELL_TEXT, tree);
      continue;
    }
    const { default: Layout } = (await import(pathToFileURL(layout).href)) as { default: Layout };
    tree = createElement(Layout as never, { params: Promise.resolve(params) }, tree);
  }
  assert.ok(underShell, `${relative(app, page)} is not under the console layout`);
  const digests: string[] = [];
  const stream = await renderToReadableStream(tree, {
    onError: (error) => {
      // An error with no digest is a real failure: kept as its message, so a test shows it.
      const digest = (error as { digest?: string }).digest ?? `error: ${String(error)}`;
      digests.push(digest);
      return digest;
    },
  });
  await stream.allReady;
  return { html: await new Response(stream).text(), digests };
}

/** From the folder of the page up to the app folder. */
function foldersAbove(app: string, folder: string): string[] {
  return relative(app, folder) === "" ? [folder] : [folder, ...foldersAbove(app, dirname(folder))];
}
