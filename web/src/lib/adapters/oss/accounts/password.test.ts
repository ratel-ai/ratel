import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createGate } from "./password";

describe("createGate", () => {
  it("runs at most `max` jobs at once and runs every job", async () => {
    const gate = createGate(2);
    let running = 0;
    let most = 0;
    const job = (i: number) =>
      gate(async () => {
        running += 1;
        most = Math.max(most, running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running -= 1;
        return i;
      });
    const results = await Promise.all([0, 1, 2, 3, 4, 5].map(job));
    assert.deepEqual(results, [0, 1, 2, 3, 4, 5]);
    assert.equal(most, 2);
  });

  it("frees the slot when a job fails", async () => {
    const gate = createGate(1);
    await assert.rejects(gate(() => Promise.reject(new Error("boom"))));
    assert.equal(await gate(async () => "next"), "next");
  });
});
