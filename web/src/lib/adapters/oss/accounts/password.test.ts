import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { createGate, verifyPassword } from "./password";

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

  it("holds the cap when a job arrives just as a slot frees and another job waits", async () => {
    // The freed slot must go to the waiting job, not to both it and the newcomer. The newcomer
    // arrives a few microtasks after the release; every distance is tried.
    for (let hops = 0; hops < 8; hops += 1) {
      const gate = createGate(2);
      let running = 0;
      let most = 0;
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const slow = () => new Promise<void>((resolve) => setTimeout(resolve, 5));
      const run = (wait: () => Promise<void>) =>
        gate(async () => {
          running += 1;
          most = Math.max(most, running);
          await wait();
          running -= 1;
        });
      const jobs = [run(() => held), run(slow), run(slow)];
      release();
      let turn = Promise.resolve();
      for (let i = 0; i < hops; i += 1) turn = turn.then(() => {});
      jobs.push(turn.then(() => run(slow)));
      await Promise.all(jobs);
      assert.equal(most, 2, `a newcomer ${hops} microtasks after the release`);
    }
  });

  it("frees the slot when a job fails", async () => {
    const gate = createGate(1);
    await assert.rejects(gate(() => Promise.reject(new Error("boom"))));
    assert.equal(await gate(async () => "next"), "next");
  });
});

describe("scripts/reset-password.sh", () => {
  it("makes a hash that verifyPassword accepts for the password it prints", async () => {
    const script = readFileSync(
      fileURLToPath(new URL("../../../../../../scripts/reset-password.sh", import.meta.url)),
      "utf8",
    );
    const [, js] = /# --- hash:start\nHASH_JS='([^']+)'\n# --- hash:end/.exec(script) ?? [];
    assert.ok(js, "the hash block is between its two markers");
    const [password, hash] = execFileSync(process.execPath, ["-"], { input: js })
      .toString()
      .trim()
      .split("\n");
    assert.equal(await verifyPassword(password, hash), true);
    assert.equal(await verifyPassword(`${password}x`, hash), false);
  });
});
