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
    // No gate layout: the pages under the shared project layout check the switch alone.
    root: "(console)/project/[projectId]/improvement/harness",
    gate: "harnessEnabledForProject",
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

// The same holds for the reader's right to see the project or the organization in the address. The
// layout's check does not hold back the page's payload, so the read behind each page takes the
// project or the organization from a scope helper, which checks the membership.
const SCOPED_ADDRESS = /\[(?:projectId|orgSlug)\]/;
const SCOPE_CHECK =
  /\b(?:requireProjectScope|getProjectScope|findProjectScope|requireOrganizationScope|findOrganizationScope|slackAppAdmin)\(/;
/** How far from the page the check may be: the page, its reads, and what those import. */
const SCOPE_CHECK_DEPTH = 3;
/** The edition's component checks the address (`composition.ui`); Improvements only redirects. */
const NO_CHECK_HERE = [
  "org/[orgSlug]/billing",
  "org/[orgSlug]/settings/danger",
  "project/[projectId]/improvement",
  "project/[projectId]/models/[page]",
];

const SRC = resolve(APP, "..");

function withoutComments(file: string): string {
  return readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
}

/** The modules a server module imports: no layout, no server action and no client component. */
function serverImports(file: string): string[] {
  return [...withoutComments(file).matchAll(/from "((?:\.{1,2}|@)\/[^"]+)"/g)].flatMap((match) => {
    const target = match[1].startsWith("@/")
      ? join(SRC, match[1].slice(2))
      : resolve(dirname(file), match[1]);
    const found = [`${target}.tsx`, `${target}.ts`, join(target, "index.ts")].find(existsSync);
    if (!found || /(?:layout|(?:project|organization)-scope)\.tsx?$/.test(found)) return [];
    return /^\s*"use (?:server|client)"/.test(withoutComments(found)) ? [] : [found];
  });
}

function checksScope(page: string): boolean {
  const seen = new Set([page]);
  let level = [page];
  for (let depth = 0; depth <= SCOPE_CHECK_DEPTH; depth += 1) {
    if (level.some((file) => SCOPE_CHECK.test(withoutComments(file)))) return true;
    level = [...new Set(level.flatMap(serverImports))].filter((file) => !seen.has(file));
    for (const file of level) seen.add(file);
  }
  return false;
}

/** A page of an old address: it draws nothing and reads nothing. */
function onlyRedirects(page: string): boolean {
  const source = withoutComments(page);
  return /\b(?:permanentRedirect|redirect)\(/.test(source) && !/<Suspense\b/.test(source);
}

test("each console page of a project or an organization checks the reader's scope itself", () => {
  const root = join(APP, "(console)");
  const pages = pagesUnder(root).filter((file) => SCOPED_ADDRESS.test(file));
  assert.ok(pages.length > 50, "the check still finds the pages");
  const unchecked = pages
    .filter((file) => !onlyRedirects(file) && !checksScope(file))
    .map((file) => relative(root, dirname(file)))
    .filter((route) => !NO_CHECK_HERE.includes(route));
  assert.deepEqual(unchecked, [], "take the project from requireProjectScope(projectId)");
});

test("no page or console component reads a project by its id alone", () => {
  const files = ["app", "components/console"]
    .flatMap((dir) =>
      readdirSync(join(SRC, dir), { recursive: true, encoding: "utf8" }).map((name) =>
        join(SRC, dir, name),
      ),
    )
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file));
  const direct = files.filter((file) => /\bgetProjectById\(/.test(withoutComments(file)));
  assert.deepEqual(
    direct.map((file) => relative(SRC, file)),
    [],
  );
});
