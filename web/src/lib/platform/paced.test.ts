import assert from "node:assert/strict";
import { test } from "node:test";
import { runNow, runPaced, type Steps } from "@/lib/platform/paced";

function* count(to: number, onStep: () => void = () => {}): Steps<number> {
  let sum = 0;
  for (let i = 1; i <= to; i += 1) {
    onStep();
    sum += i;
    yield;
  }
  return sum;
}

test("runNow runs every step at once and returns the result", () => {
  assert.equal(runNow(count(4)), 10);
});

test("runPaced gives the same result, and pauses each time a slice is used up", async () => {
  let clock = 0;
  let pauses = 0;
  const result = await runPaced(
    // Each step takes 10 ms.
    count(10, () => {
      clock += 10;
    }),
    {
      sliceMs: 25,
      now: () => clock,
      pause: async () => {
        pauses += 1;
      },
    },
  );
  assert.equal(result, 55);
  assert.equal(pauses, 3, "after 30, 60 and 90 ms");
});

test("other work of the process runs during a paced job, not only after it", async () => {
  const order: string[] = [];
  const job = runPaced(
    count(50, () => {
      const until = performance.now() + 1;
      while (performance.now() < until);
    }),
    { sliceMs: 5 },
  ).then(() => order.push("job"));
  setImmediate(() => order.push("other work"));
  await job;
  assert.deepEqual(order, ["other work", "job"]);
});

test("an error in a step fails the paced job", async () => {
  const failed = new Error("step failed");
  await assert.rejects(
    runPaced(
      count(3, () => {
        throw failed;
      }),
    ),
    failed,
  );
});
