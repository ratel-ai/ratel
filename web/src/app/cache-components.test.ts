import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import nextConfig from "../../next.config";

const WEB = join(import.meta.dirname, "..", "..");
// The Cloud edition's modules, when the private checkout is there: its route stubs and pages too.
const EE = join(WEB, "..", "ee", "src", "src");

/** Route segment configs Cache Components replaces: `dynamic`, `revalidate`, `fetchCache`, and `runtime`, Node's default. */
const LEGACY_SEGMENT_CONFIG = /^export const (dynamic|runtime|revalidate|fetchCache)\b/m;

function sources(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile() && /\.(ts|tsx)$/.test(d.name) && !/\.test\.tsx?$/.test(d.name))
    .map((d) => join(d.parentPath, d.name));
}

test("Cache Components is on, Partial Prefetching off", () => {
  assert.equal(nextConfig.cacheComponents, true);
  assert.equal(nextConfig.partialPrefetching, false);
});

test("no route exports a segment config Cache Components rejects", () => {
  const folders = [join(WEB, "src", "app"), ...(existsSync(EE) ? [EE] : [])];
  const offenders = folders
    .flatMap(sources)
    .filter((file) => LEGACY_SEGMENT_CONFIG.test(readFileSync(file, "utf8")))
    .map((file) => relative(WEB, file));
  assert.deepEqual(offenders, []);
});

// Agent health and Overview draw their header first: `header-first.test.ts` covers them.
