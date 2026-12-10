#!/usr/bin/env node
// Mechanical import-boundary check for the commercial modules in ee/.
// Usage (from repo root): node scripts/check-ee-boundary.mjs
//
// Two rules, one directory name:
//   inward:  nothing outside ee/ imports from ee/, except the route stubs under app/(ee)/
//            and proxy.ts, which exist only because Next.js defines routes by file position.
//   outward: ee/ reaches the application tree only through lib/contracts/.
//
// It reads import specifiers, so it cannot see a build alias that points into ee/.
// The seam (#ee-composition) is exactly such an alias: a companion check on the alias
// set belongs with this one before it guards anything in CI.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, "..");
const EE_ROOT = join(REPO_ROOT, "ee");
const SCAN_ROOTS = [join(REPO_ROOT, "web"), join(REPO_ROOT, "mcp-apps"), EE_ROOT];

// app/(ee)/ is gitignored and holds only the stubs link-ee.mjs copies from ee/src/src/routes,
// so the whole folder is the exception. The proxy stub sits at a fixed path beside core files.
const EE_ROUTES = join(REPO_ROOT, "web", "src", "app", "(ee)") + sep;
const EE_PROXY = join(REPO_ROOT, "web", "src", "proxy.ts");

export const allowsInward = (file) => file === EE_PROXY || file.startsWith(EE_ROUTES);

// Static imports, re-exports, `require()` and dynamic `import()`: the specifier is group 1, 2 or 3.
// Shared with check-layers.mjs, so one regex decides what an import is.
export const IMPORT_RE =
  /(?:import|export)\s+(?:type\s+)?(?:[^"'`]*?\s+from\s+)?["']([^"']+)["']|require\s*\(\s*["']([^"']+)["']\s*\)|import\s*\(\s*["']([^"']+)["']\s*\)/g;

// web/.perf holds the perf scripts' kept builds: whole checkouts of other commits, not this tree.
const SKIPPED = new Set(["node_modules", ".next", ".perf"]);

export function walk(dir, visit) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir)) {
    if (SKIPPED.has(entry)) continue;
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

const isInsideEe = (file) => file === EE_ROOT || file.startsWith(EE_ROOT + sep);

function pointsIntoEe(fromFile, specifier) {
  if (specifier === "@ee" || specifier.startsWith("@ee/")) return true;
  if (!specifier.startsWith(".")) return false;
  return isInsideEe(resolve(dirname(fromFile), specifier));
}

export function scanEeBoundary() {
  const violations = [];

  for (const root of SCAN_ROOTS) {
    walk(root, (file) => {
      const rel = relative(REPO_ROOT, file);
      const insideEe = isInsideEe(file);

      for (const { specifier, line } of collectImports(file)) {
        const at = { path: rel, line };

        if (!insideEe) {
          if (pointsIntoEe(file, specifier) && !allowsInward(file)) {
            violations.push({ ...at, reason: `inward import of ee/ via ${JSON.stringify(specifier)}` });
          }
          continue;
        }

        // Inside ee/: contracts, itself, and npm packages only.
        if (specifier === "@/lib/contracts" || specifier.startsWith("@/lib/contracts/")) continue;
        if (pointsIntoEe(file, specifier)) continue;
        if (specifier.startsWith("@/")) {
          violations.push({ ...at, reason: `outward import of core via ${JSON.stringify(specifier)}` });
        } else if (specifier.startsWith(".")) {
          violations.push({ ...at, reason: `outward relative import of core via ${JSON.stringify(specifier)}` });
        }
      }
    });
  }

  return violations;
}

if (process.argv[1] != null && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const violations = scanEeBoundary();
  for (const v of violations) console.error(`${v.path}:${v.line}  ${v.reason}`);
  if (violations.length > 0) process.exit(1);
  console.log("ee boundary clean: 0 violations");
}
