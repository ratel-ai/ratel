#!/usr/bin/env node
// Mechanical import-boundary check between the core and an edition (ADR-0022).
// Usage (from repo root): node scripts/check-ee-boundary.mjs
//
// One rule: the core never imports the edition alias (`@ee/...`). The exceptions are the route
// stubs under app/(ee)/ and proxy.ts, which an edition places there because Next.js defines
// routes by file position. The rule for the other direction (an edition reaches the core only
// through lib/contracts/) is checked where the edition lives.
//
// It reads import specifiers, so it cannot see a build alias that points into an edition.
// The seam (#ee-composition) is exactly such an alias: a companion check on the alias
// set belongs with this one before it guards anything in CI.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, "..");
const SCAN_ROOTS = [join(REPO_ROOT, "web"), join(REPO_ROOT, "mcp-apps")];

// app/(ee)/ is gitignored and holds only the stubs link-ee.mjs copies from an edition's routes,
// so the whole folder is the exception. The proxy stub sits at a fixed path beside core files.
const EE_ROUTES = join(REPO_ROOT, "web", "src", "app", "(ee)") + sep;
const EE_PROXY = join(REPO_ROOT, "web", "src", "proxy.ts");

export const allowsInward = (file) => file === EE_PROXY || file.startsWith(EE_ROUTES);

// Static imports, re-exports, `require()` and dynamic `import()`: the specifier is group 1, 2 or 3.
// Shared with check-layers.mjs, so one regex decides what an import is.
export const IMPORT_RE =
  /(?:import|export)\s+(?:type\s+)?(?:[^"'`]*?\s+from\s+)?["']([^"']+)["']|require\s*\(\s*["']([^"']+)["']\s*\)|import\s*\(\s*["']([^"']+)["']\s*\)/g;

export function walk(dir, visit) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".next") continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, visit);
    else if (/\.tsx?$/.test(entry)) visit(full);
  }
}

/** Every import specifier in a file, with its 1-based line. */
export function collectImports(file) {
  const out = [];
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  lines.forEach((line, i) => {
    IMPORT_RE.lastIndex = 0;
    let match;
    while ((match = IMPORT_RE.exec(line)) !== null) {
      const specifier = match[1] ?? match[2] ?? match[3];
      if (specifier != null) out.push({ specifier, line: i + 1 });
    }
  });
  return out;
}

const pointsIntoEdition = (specifier) => specifier === "@ee" || specifier.startsWith("@ee/");

export function scanEeBoundary() {
  const violations = [];

  for (const root of SCAN_ROOTS) {
    walk(root, (file) => {
      if (allowsInward(file)) return;
      for (const { specifier, line } of collectImports(file)) {
        if (!pointsIntoEdition(specifier)) continue;
        violations.push({
          path: relative(REPO_ROOT, file),
          line,
          reason: `import of the edition via ${JSON.stringify(specifier)}`,
        });
      }
    });
  }

  return violations;
}

if (process.argv[1] != null && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const violations = scanEeBoundary();
  for (const v of violations) console.error(`${v.path}:${v.line}  ${v.reason}`);
  if (violations.length > 0) process.exit(1);
  console.log("edition boundary clean: 0 violations");
}
