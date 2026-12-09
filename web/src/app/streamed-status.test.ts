import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeGetServerInsertedHTML } from "next/dist/server/app-render/make-get-server-inserted-html";
import { notFound, redirect } from "next/navigation";

// Under Cache Components a page's request-time notFound() or redirect() streams after the shell,
// so the response is already 200 (decision soft-404-ok; Next's docs: 03-file-conventions/loading.md,
// "Status codes"). These pin what Next writes into the streamed HTML in its place.

const APP = import.meta.dirname;

/** What Next inserts into the streamed HTML once a render has thrown `thrown`. */
async function insertedHtmlAfter(thrown: () => never): Promise<string> {
  let captured: unknown;
  try {
    thrown();
  } catch (error) {
    captured = error;
  }
  const insert = makeGetServerInsertedHTML({
    polyfills: [],
    renderServerInsertedHTML: () => [],
    serverCapturedErrors: [captured as Error],
    tracingMetadata: undefined,
    basePath: "",
  });
  return insert();
}

test("a streamed notFound() writes a noindex robots tag, so a 200 not-found stays out of search", async () => {
  const html = await insertedHtmlAfter(() => notFound());
  assert.match(html, /<meta name="robots" content="noindex"\/>/);
});

test("a streamed redirect() writes a refresh to its target, besides the client router's redirect", async () => {
  const html = await insertedHtmlAfter(() => redirect("/project/p"));
  assert.match(
    html,
    /<meta id="__next-page-redirect" http-equiv="refresh" content="1;url=\/project\/p"\/>/,
  );
});

/** The page's source, for the wiring checks below. */
function page(route: string): string {
  return readFileSync(join(APP, route, "page.tsx"), "utf8");
}

test("the report and share pages answer an unknown project or token with notFound()", () => {
  for (const route of [
    "(report)/report/health/[projectId]",
    "share/(view)/health/[token]",
    "share/(print)/health/[token]/report",
  ]) {
    const source = page(route);
    assert.match(source, /import \{[^}]*\bnotFound\b[^}]*\} from "next\/navigation"/, route);
    assert.match(source, /\bnotFound\(\)/, route);
  }
});

test("/ lands on the console with redirect(), unless the edition replaces it", () => {
  const source = page(".");
  assert.match(source, /import \{[^}]*\bredirect\b[^}]*\} from "next\/navigation"/);
  assert.match(source, /if \(href\) redirect\(href\)/);
});
