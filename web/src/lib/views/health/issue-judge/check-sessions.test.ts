import assert from "node:assert/strict";
import { test } from "node:test";
import { pickCheckSessions } from "./check-sessions";

/** The sessions a check reads: both sides filled in the candidates' order, a few reads at a time. */

interface Read {
  sessionId: string;
  hasIssue: boolean;
}

/** A reader whose reads end in reverse order, counting the reads that run at once. */
function reader(issueIds: ReadonlySet<string>, skipped: ReadonlySet<string> = new Set()) {
  const started: string[] = [];
  let running = 0;
  let most = 0;
  const pending: Array<() => void> = [];
  const read = (sessionId: string): Promise<Read | null> => {
    started.push(sessionId);
    running += 1;
    most = Math.max(most, running);
    return new Promise((resolve) => {
      pending.push(() => {
        running -= 1;
        resolve(skipped.has(sessionId) ? null : { sessionId, hasIssue: issueIds.has(sessionId) });
      });
      // Each read ends after the reads started after it: the last one started ends first.
      queueMicrotask(() => {
        if (pending.length === 0) return;
        setImmediate(() => {
          while (pending.length > 0) pending.pop()?.();
        });
      });
    });
  };
  return { read, started, most: () => most };
}

const ids = (count: number) => Array.from({ length: count }, (_, i) => `s${i}`);

test("each side keeps the first sessions in the candidates' order, though reads end out of order", async () => {
  const candidates = ids(12);
  const { read } = reader(new Set(["s1", "s4", "s5", "s9"]), new Set(["s2"]));
  const picked = await pickCheckSessions(candidates, read, { perSide: 3, concurrency: 4 });
  assert.deepEqual(
    picked.withIssue.map((one) => one.sessionId),
    ["s1", "s4", "s5"],
  );
  assert.deepEqual(
    picked.without.map((one) => one.sessionId),
    ["s0", "s3", "s6"],
  );
});

test("reads run at most `concurrency` at once, and more than one at once", async () => {
  const { read, most } = reader(new Set(ids(40).filter((_, i) => i % 2 === 0)));
  await pickCheckSessions(ids(40), read, { perSide: 100, concurrency: 8 });
  assert.equal(most(), 8);
});

test("no read starts once both sides are full", async () => {
  // Sides fill at s3 (s0, s2 with the issue; s1, s3 without): the group of four ends there.
  const { read, started } = reader(new Set(ids(40).filter((_, i) => i % 2 === 0)));
  await pickCheckSessions(ids(40), read, { perSide: 2, concurrency: 4 });
  assert.deepEqual(started, ["s0", "s1", "s2", "s3"]);
});

test("too few candidates: every one is read, and a side can stay short", async () => {
  const { read, started } = reader(new Set(["s0"]));
  const picked = await pickCheckSessions(ids(5), read, { perSide: 3, concurrency: 2 });
  assert.equal(started.length, 5);
  assert.equal(picked.withIssue.length, 1);
  assert.equal(picked.without.length, 3);
});
