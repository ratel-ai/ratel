import assert from "node:assert/strict";
import { test } from "node:test";
import { evalRunsLane } from "../run-lane";

/** A lane over open runs in memory. `stepOf` is what a step of a run does. */
function lane(
  open: Array<{ id: string; projectId: string }>,
  stepOf: (id: string) => Promise<boolean> | boolean = () => true,
) {
  const steps: string[] = [];
  const errors: string[] = [];
  const state = { now: 1_000_000, reads: 0, off: false };
  const made = evalRunsLane({
    offForAll: () => state.off,
    listRunning: async () => {
      state.reads += 1;
      return open;
    },
    step: async ({ id }) => {
      steps.push(id);
      return stepOf(id);
    },
    onError: ({ id }) => errors.push(id),
    now: () => state.now,
  });
  return { step: made.step, steps, errors, state };
}

test("a slow step of one project holds its own runs only", async () => {
  const slow = Promise.withResolvers<boolean>();
  const t = lane(
    [
      { id: "slow", projectId: "a" },
      { id: "same project", projectId: "a" },
      { id: "other project", projectId: "b" },
    ],
    (id) => (id === "slow" ? slow.promise : true),
  );
  const held = t.step();
  for (let round = 0; round < 3; round += 1) {
    await t.step();
    t.state.now += 3_000;
  }
  assert.deepEqual(t.steps, ["slow", "other project", "other project", "other project"]);
  slow.resolve(true);
  await held;
  assert.ok(t.steps.includes("same project"), "the project goes on after the slow step");
});

test("the loops of a process do not step one run again at once", async () => {
  const t = lane([{ id: "one", projectId: "a" }]);
  await Promise.all([t.step(), t.step(), t.step()]);
  await t.step();
  assert.deepEqual(t.steps, ["one"]);
  t.state.now += 3_000;
  await t.step();
  assert.deepEqual(t.steps, ["one", "one"]);
});

test("a run whose step fails, or that cannot move, waits a minute, and the next runs go on", async () => {
  const t = lane(
    [
      { id: "broken", projectId: "a" },
      { id: "flag off", projectId: "b" },
      { id: "good", projectId: "c" },
    ],
    (id) => {
      if (id === "broken") throw new Error("database gone");
      return id === "good";
    },
  );
  await t.step();
  t.state.now += 3_000;
  await t.step();
  assert.deepEqual(t.steps, ["broken", "flag off", "good", "good"]);
  assert.deepEqual(t.errors, ["broken"]);
  t.state.now += 60_000;
  await t.step();
  assert.deepEqual(t.steps.slice(4), ["broken", "flag off", "good"]);
});

test("with no open run a step is one read, and none with evals off", async () => {
  const t = lane([]);
  await t.step();
  assert.equal(t.state.reads, 1);
  t.state.off = true;
  await t.step();
  assert.equal(t.state.reads, 1);
});

test("a pass over many runs ends at one deadline, so a stop of the process does not wait for all", async () => {
  const open = Array.from({ length: 40 }, (_, n) => ({
    id: `run ${n}`,
    projectId: `project ${n}`,
  }));
  const t = lane(open, () => {
    t.state.now += 5_000;
    return true;
  });
  await t.step();
  assert.ok(t.steps.length <= 5, `${t.steps.length} runs in one pass`);
});
