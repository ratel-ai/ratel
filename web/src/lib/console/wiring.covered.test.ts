import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { sectionJobKinds } from "@/lib/views/freshness/sections";

// Nightly lane: cases of `wiring.test.ts` that `ship.test.ts` and `edition-slots.test.ts` cover.

const APP_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const source = (path: string): string => readFileSync(join(APP_ROOT, path), "utf8");

test("the Tasks page's freshness waits on the task scores, a job this edition runs", () => {
  assert.ok(sectionJobKinds("tasks").includes("score_tasks"));
});

test("the project layout returns its page when no database is configured", () => {
  assert.match(
    source("app/(console)/project/[projectId]/layout.tsx"),
    /if \(!\(await dbConfigured\(\)\)\) return children/,
  );
});

test("startup lends the edition the onboarding service with the other core services", () => {
  assert.match(source("instrumentation-node.ts"), /\bonboarding: createOnboardingService\(\)/);
});
