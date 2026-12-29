import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { CollectingState } from "@/components/console/health/CollectingState";
import { render } from "@/lib/views/tasks/test-support";

const PROJECT = "p1";

test("health v1 waiting state: create without a key, first trace and view with one", () => {
  const none = render(createElement(CollectingState, { projectId: PROJECT, turns: 0, floor: 50 }));
  assert.match(none, />Create an API key</);
  assert.doesNotMatch(none, /Send your first trace/);
  const keyed = render(
    createElement(CollectingState, { projectId: PROJECT, turns: 0, floor: 50, hasApiKey: true }),
  );
  assert.match(keyed, />Send your first trace<[\s\S]*>View API keys</);
  assert.doesNotMatch(keyed, /Create an API key/);
});
