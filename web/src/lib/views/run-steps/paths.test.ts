import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parseSequenceIndex,
  parseTasksView,
  sequenceHref,
  tasksHref,
} from "@/lib/views/run-steps/paths";

test("Tasks › By steps exists only with runSteps on: off, ?view=steps reads as the tasks", () => {
  assert.equal(parseTasksView("steps", true), "steps");
  assert.equal(parseTasksView("steps", false), "tools");
  assert.equal(parseTasksView(undefined, true), "tools");
  assert.equal(parseTasksView(["steps"], true), "steps");
});

test("the view and the open sequence live in the URL", () => {
  assert.equal(tasksHref("p"), "/project/p/tasks");
  assert.equal(tasksHref("p", "steps"), "/project/p/tasks?view=steps");
  assert.equal(sequenceHref("p", 0), "/project/p/tasks?view=steps");
  assert.equal(sequenceHref("p", 2), "/project/p/tasks?view=steps&seq=2");
  assert.equal(parseSequenceIndex("2", 5), 2);
  assert.equal(parseSequenceIndex("9", 5), 0, "past the list: the first");
  assert.equal(parseSequenceIndex("x", 5), 0);
});
