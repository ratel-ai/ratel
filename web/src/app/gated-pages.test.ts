import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";

// A gate layout's notFound() streams after the console shell (ADR 0023), and Next renders a page
// beside its layouts, so a page would still stream its data under the not-found screen. Each page
// under a gate group therefore checks the gate itself, or through a local helper it imports.
// The same holds for the edition's access gate (Cloud's waitlist) in a layout: the page's payload
// still streams, and a client navigation fetches the page alone.

const APP = import.meta.dirname;

const GATED_GROUPS = [
  {
    root: "(console)/(sandbox-gate)/project/[projectId]",
    gate: "sandboxesEnabledForProject",
    redirectOnly: ["sandbox-builds/new"],
  },
  {
    root: "(console)/(sentiment-gate)/project/[projectId]",
    gate: "readSentimentScope",
    redirectOnly: [],
  },
  {
    root: "(console)/(connect-gate)",
    gate: "readConnectAccess",
    redirectOnly: [],
  },
  {
    // The layout keeps the card mounted across steps; each step is gated in the page too.
    root: "onboarding/[projectId]",
    gate: "withConsoleAccessGate",
    redirectOnly: [],
  },
];

function pagesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return pagesUnder(path);
    return entry.name === "page.tsx" ? [path] : [];
  });
}

/** The page's source and the sources of the local modules it imports (`./x`, `../x`). */
function sourceWithLocalImports(file: string): string {
  const source = readFileSync(file, "utf8");
  const locals = [...source.matchAll(/from "(\.{1,2}\/[^"]+)"/g)].map((match) =>
    resolve(dirname(file), `${match[1]}.tsx`),
  );
  return [source, ...locals.filter(existsSync).map((path) => readFileSync(path, "utf8"))].join(
    "\n",
  );
}

for (const group of GATED_GROUPS) {
  test(`each page under ${group.root} checks ${group.gate} itself`, () => {
    const root = join(APP, group.root);
    const pages = pagesUnder(root);
    assert.ok(pages.length > 0, group.root);
    for (const file of pages) {
      const route = relative(root, dirname(file));
      if (group.redirectOnly.includes(route)) continue;
      assert.ok(new RegExp(`\\b${group.gate}\\(`).test(sourceWithLocalImports(file)), route);
    }
  });
}
