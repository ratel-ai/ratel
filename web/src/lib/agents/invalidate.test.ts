import assert from "node:assert/strict";
import { test } from "node:test";
import { agentViewPaths, invalidateAgentViews } from "./invalidate";

const PROJECT = "11111111-1111-4111-8111-111111111111";

test("the agent's pages are the Agent tab, each of its sections and the Overview, as pathnames", () => {
  // A literal pathname, with no type, is the tag Next gives the page at that address. A type
  // would name a route file (`/(console)/project/[projectId]/...`), which these are not.
  assert.deepEqual(agentViewPaths(PROJECT), [
    `/project/${PROJECT}/agent`,
    `/project/${PROJECT}/agent/memory`,
    `/project/${PROJECT}/agent/routines`,
    `/project/${PROJECT}/agent/usage`,
    `/project/${PROJECT}`,
  ]);
});

test("invalidating revalidates each of the agent's pages, with no type", () => {
  const revalidated: unknown[][] = [];
  invalidateAgentViews(PROJECT, (...args) => revalidated.push(args));
  assert.deepEqual(
    revalidated,
    agentViewPaths(PROJECT).map((path) => [path]),
  );
});

test("outside a request (a job) there is nothing to invalidate, and the write stands", () => {
  const logged: unknown[] = [];
  // Next's own revalidatePath, with no request: it refuses, and the helper does nothing.
  assert.doesNotThrow(() =>
    invalidateAgentViews(PROJECT, undefined, (error) => logged.push(error)),
  );
  assert.deepEqual(logged, []);
});

test("any other failure of the revalidation is logged, and the write stands", () => {
  const logged: [unknown, string][] = [];
  const failure = new Error("Route /x used revalidatePath during render");
  assert.doesNotThrow(() =>
    invalidateAgentViews(
      PROJECT,
      () => {
        throw failure;
      },
      (error, projectId) => logged.push([error, projectId]),
    ),
  );
  assert.deepEqual(logged, [[failure, PROJECT]]);
});
