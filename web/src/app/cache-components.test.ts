import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { type ReactElement, Suspense } from "react";
import * as healthPage from "@/app/(console)/project/[projectId]/health/page";
import * as overviewPage from "@/app/(console)/project/[projectId]/page";
import { SummarySkeleton } from "@/components/console/health/v2/SummarySkeleton";
import { OverviewSkeleton } from "@/components/console/home/OverviewSkeleton";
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

const props = {
  params: new Promise<{ projectId: string }>(() => {}),
  searchParams: new Promise<Record<string, string | string[] | undefined>>(() => {}),
};

for (const [name, page, Skeleton] of [
  ["Agent health", healthPage, SummarySkeleton],
  ["Overview", overviewPage, OverviewSkeleton],
] as const) {
  test(`${name} renders its skeleton before any read, so the App Shell carries it`, () => {
    assert.equal("instant" in page, false, "the pilot is validated, not opted out");
    // Synchronous: params that never resolve still give the boundary and its fallback.
    const tree = page.default(props) as ReactElement<{ fallback: ReactElement }>;
    assert.equal(tree.type, Suspense);
    assert.equal(tree.props.fallback.type, Skeleton);
  });
}
