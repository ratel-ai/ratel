import assert from "node:assert/strict";
import { test } from "node:test";
import { agentViewPaths, invalidateAgentViews } from "./invalidate";

const PROJECT = "11111111-1111-4111-8111-111111111111";

test("the agent's pages are the Agent tab with its sections and the Overview", () => {
  assert.deepEqual(agentViewPaths(PROJECT), [
    { path: `/project/${PROJECT}/agent`, type: "layout" },
    { path: `/project/${PROJECT}`, type: "page" },
  ]);
});

test("invalidating revalidates each of the agent's pages", () => {
  const revalidated: [string, string | undefined][] = [];
  invalidateAgentViews(PROJECT, (path, type) => revalidated.push([path, type]));
  assert.deepEqual(revalidated, [
    [`/project/${PROJECT}/agent`, "layout"],
    [`/project/${PROJECT}`, "page"],
  ]);
});

test("outside a request (a job) there is nothing to invalidate, and the write stands", () => {
  // Next's own revalidatePath, with no request: it refuses, and the helper does nothing.
  assert.doesNotThrow(() => invalidateAgentViews(PROJECT));
});

test("any other failure of the revalidation is not hidden", () => {
  assert.throws(
    () =>
      invalidateAgentViews(PROJECT, () => {
        throw new Error("Route /x used revalidatePath during render");
      }),
    /during render/,
  );
});
