import assert from "node:assert/strict";
import { test } from "node:test";
import { enqueueFirstSignalRun } from "./compute-job";
import { firstLookDue, firstReadingFields } from "./first-look";

test("no first look for a project that gets none, or under the look's floor", () => {
  assert.equal(firstLookDue(null, 40, null), false);
  assert.equal(firstLookDue(null, 9, 10), false);
});

test("the first look is due at the look's floor, with no reading yet", () => {
  assert.equal(firstLookDue(null, 10, 10), true);
  assert.equal(firstLookDue(null, 37, 10), true);
});

test("a thin reading from before the floor does not stand for the look", () => {
  assert.equal(firstLookDue({ turnsScanned: 3 }, 12, 10), true);
});

test("one look only: a reading that read the look's turns is it", () => {
  assert.equal(firstLookDue({ turnsScanned: 10 }, 25, 10), false);
  assert.equal(firstLookDue({ turnsScanned: 31 }, 49, 10), false);
});

type Deps = NonNullable<Parameters<typeof enqueueFirstSignalRun>[1]>;
type Run = Awaited<ReturnType<NonNullable<Deps["latestRun"]>>>;

/** The hook with its reads stubbed: what it enqueued, for a latest run and a turn count. */
async function enqueued(input: {
  latest: { status: string; turnsScanned: number } | null;
  closed: number;
  lookFloor: number | null | undefined;
}): Promise<string[]> {
  const triggers: string[] = [];
  const queued = await enqueueFirstSignalRun("p-1", {
    latestRun: async () => input.latest as Run,
    enqueue: (async (_projectId: string, trigger: string) => {
      triggers.push(trigger);
      return "job-1";
    }) as unknown as Deps["enqueue"],
    countClosed: async () => input.closed,
    countFixes: async () => ({}),
    now: () => new Date("2026-12-15T10:00:00Z"),
    floor: 50,
    ...(input.lookFloor === undefined
      ? {}
      : { firstLookFloor: async () => input.lookFloor ?? null }),
  });
  assert.equal(queued, triggers.length > 0);
  return triggers;
}

test("a new project with the flow on gets its first reading at ten closed turns", async () => {
  assert.deepEqual(await enqueued({ latest: null, closed: 10, lookFloor: 10 }), ["first_build"]);
});

test("without the first look, ten closed turns queue nothing: the usual floor stands", async () => {
  assert.deepEqual(await enqueued({ latest: null, closed: 10, lookFloor: null }), []);
  assert.deepEqual(await enqueued({ latest: null, closed: 49, lookFloor: null }), []);
});

test("after the look, nothing more is queued until the usual floor", async () => {
  const looked = { status: "completed", turnsScanned: 10 };
  assert.deepEqual(await enqueued({ latest: looked, closed: 30, lookFloor: 10 }), []);
  assert.deepEqual(await enqueued({ latest: looked, closed: 50, lookFloor: 10 }), ["first_build"]);
});

test("at the usual floor the look's floor is not asked for", async () => {
  const triggers: string[] = [];
  await enqueueFirstSignalRun("p-1", {
    latestRun: async () => null as Run,
    enqueue: (async (_projectId: string, trigger: string) => {
      triggers.push(trigger);
      return "job-1";
    }) as unknown as Deps["enqueue"],
    countClosed: async () => 50,
    countFixes: async () => ({}),
    now: () => new Date("2026-12-15T10:00:00Z"),
    floor: 50,
    firstLookFloor: async () => assert.fail("the usual floor is reached: no look to decide"),
  });
  assert.deepEqual(triggers, ["first_build"]);
});

const FINISHED = new Date("2026-12-15T10:30:00Z");

test("a project's first completed reading says so, with the project's age in seconds", () => {
  assert.deepEqual(
    firstReadingFields({
      previous: null,
      projectCreatedAt: new Date("2026-12-15T10:00:00Z"),
      finishedAt: FINISHED,
    }),
    { first_reading: true, project_age_s: 1800 },
  );
});

test("a failed run before it does not take the first reading's place", () => {
  assert.deepEqual(
    firstReadingFields({
      previous: { status: "failed" },
      projectCreatedAt: null,
      finishedAt: FINISHED,
    }),
    { first_reading: true, project_age_s: null },
  );
});

test("a reading after a completed one is not the first", () => {
  assert.deepEqual(
    firstReadingFields({
      previous: { status: "completed" },
      projectCreatedAt: new Date("2026-12-01T00:00:00Z"),
      finishedAt: FINISHED,
    }),
    { first_reading: false },
  );
});
