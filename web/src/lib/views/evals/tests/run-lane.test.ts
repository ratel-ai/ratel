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
  return { step: made.step, loops: made.concurrency, steps, errors, state };
}

/** Lets the loops that do not wait for a step go on. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("beside a slow step of a run, the other runs of its project go on, one at a time", async () => {
  const slow = Promise.withResolvers<boolean>();
  const t = lane(
    [
      { id: "slow", projectId: "a" },
      { id: "second", projectId: "a" },
      { id: "third", projectId: "a" },
    ],
    (id) => (id === "slow" ? slow.promise : true),
  );
  const held = t.step();
  await t.step();
  assert.deepEqual(t.steps, ["slow", "second", "third"]);
  t.state.now += 3_000;
  await t.step();
  assert.deepEqual(t.steps.slice(3), ["second", "third"], "a run in a step is not stepped again");
  slow.resolve(true);
  await held;
  t.state.now += 3_000;
  await t.step();
  assert.deepEqual(t.steps.slice(5), ["slow", "second", "third"]);
});

test("a project with 12 open runs takes 2 loops, and the run of another project gets its step in the next pass", async () => {
  const never = new Promise<boolean>(() => {});
  const ofA = Array.from({ length: 12 }, (_, n) => ({ id: `a${n}`, projectId: "a" }));
  const t = lane([...ofA, { id: "b", projectId: "b" }], (id) => (id === "b" ? true : never));
  void t.step();
  void t.step();
  await settle();
  assert.deepEqual(t.steps, ["a0", "a1"]);
  await t.step();
  assert.deepEqual(t.steps, ["a0", "a1", "b"]);
});

test("one project at a time has a second loop, so 3 projects with slow steps leave one to the others", async () => {
  const never = new Promise<boolean>(() => {});
  const slow = ["a", "b", "c"].flatMap((projectId) =>
    ["1", "2"].map((run) => ({ id: `${projectId}${run}`, projectId })),
  );
  const t = lane([...slow, { id: "other", projectId: "other" }], (id) =>
    id === "other" ? true : never,
  );
  for (let loop = 1; loop < t.loops; loop += 1) void t.step();
  await settle();
  assert.deepEqual(t.steps, ["a1", "a2", "b1", "c1"]);
  await t.step();
  assert.equal(t.steps.at(-1), "other");
});

test("the end of a second run gives the second loop back", async () => {
  const ends = new Map<string, (moved: boolean) => void>();
  const t = lane(
    [
      { id: "a1", projectId: "a" },
      { id: "a2", projectId: "a" },
      { id: "b1", projectId: "b" },
      { id: "b2", projectId: "b" },
    ],
    (id) => new Promise((resolve) => ends.set(id, resolve)),
  );
  for (let loop = 0; loop < 3; loop += 1) void t.step();
  await settle();
  assert.deepEqual(t.steps, ["a1", "a2", "b1"]);
  void t.step();
  await settle();
  assert.equal(t.steps.length, 3, "no second loop for b");
  ends.get("a2")?.(true);
  await settle();
  void t.step();
  await settle();
  assert.deepEqual(t.steps, ["a1", "a2", "b1", "b2"], "a1 still has its loop");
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
