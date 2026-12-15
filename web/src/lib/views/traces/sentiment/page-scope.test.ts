import assert from "node:assert/strict";
import { test } from "node:test";
import type { ProjectScope } from "@/lib/console/scope/project-scope";
import { sentimentPageScope } from "@/lib/views/traces/sentiment/page-scope";

/**
 * Whether Sentiment analysis and Root cause analysis render or 404 (not an upstream file): both
 * pages ask `sentimentPageScope`, and `wiring.test.ts` checks that they do.
 */

const SCOPE = {
  project: { id: "p1" },
  organization: { id: "o1" },
} as unknown as ProjectScope;

function deps(over: { dbConfigured?: boolean } = {}) {
  const asked: string[] = [];
  return {
    asked,
    deps: {
      dbConfigured: () => over.dbConfigured ?? true,
      getProjectScope: async (projectId: string) => {
        asked.push(projectId);
        return SCOPE;
      },
    },
  };
}

test("with a database: the project's scope", async () => {
  const on = deps();
  assert.equal(await sentimentPageScope("p1", on.deps), SCOPE);
  assert.deepEqual(on.asked, ["p1"]);
});

test("without a database there is no page, and nothing is read", async () => {
  const none = deps({ dbConfigured: false });
  assert.equal(await sentimentPageScope("p1", none.deps), null);
  assert.deepEqual(none.asked, []);
});
