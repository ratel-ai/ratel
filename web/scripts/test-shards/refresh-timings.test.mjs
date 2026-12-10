import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeTimes, parseTimes } from "./refresh-timings.mjs";

const line = (text) => `2026-12-10T21:31:19.1234567Z [test-shards] ${text}`;

test("the times come from the log lines of the runner, and other lines are ignored", () => {
  const log = [
    line("1/6: 60 isolated files"),
    "2026-12-10T21:31:19.1234567Z ✔ time unit 9 src/other.test.ts (2ms)",
    line("time unit 0.012 src/app/(console)/[id]/page.test.ts"),
    line("time isolated 12.345 src/lib/b.test.ts"),
  ].join("\n");
  assert.deepEqual(parseTimes(log), {
    "src/app/(console)/[id]/page.test.ts": 0.012,
    "src/lib/b.test.ts": 12.345,
  });
});

test("a file gets the median of its times, in the order of the file names", () => {
  const merged = mergeTimes([
    { "b.test.ts": 4, "a.test.ts": 1 },
    { "b.test.ts": 5.004, "a.test.ts": 9 },
    { "b.test.ts": 30, "a.test.ts": 2, "new.test.ts": 0.1 },
  ]);
  assert.deepEqual(Object.entries(merged), [
    ["a.test.ts", 2],
    ["b.test.ts", 5],
    ["new.test.ts", 0.1],
  ]);
});
