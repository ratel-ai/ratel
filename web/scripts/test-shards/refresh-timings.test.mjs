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

test("one odd time of a file does not change its time, and the files are in name order", () => {
  const usual = Object.fromEntries([..."jihgfedcba"].map((name) => [`${name}.test.ts`, 4]));
  const merged = mergeTimes([usual, usual, { ...usual, "a.test.ts": 40, "new.test.ts": 0.1 }]);
  assert.deepEqual(Object.keys(merged), [...Object.keys(usual).sort(), "new.test.ts"]);
  for (const file of Object.keys(usual)) assert.ok(Math.abs(merged[file] - 4) < 0.5, merged[file]);
});

// Hosted runners differ by half. Without this, each file of a slow runner looks like a slow file.
test("the speed of the runner of a shard does not count as the time of its files", () => {
  const cost = Object.fromEntries([...Array(30)].map((_, i) => [`f${i}.test.ts`, 2 + (i % 7)]));
  const shard = (slowness, has) =>
    Object.fromEntries(
      Object.entries(cost)
        .filter((_, i) => has(i))
        .map(([file, seconds]) => [file, seconds * slowness]),
    );
  const merged = mergeTimes([
    shard(1.4, (i) => i < 15),
    shard(1, (i) => i >= 15),
    shard(1.4, (i) => i < 15),
    shard(1, (i) => i >= 15),
    shard(1, (i) => i % 2 === 0),
    shard(1, (i) => i % 2 === 1),
  ]);
  const ratios = Object.entries(merged).map(([file, seconds]) => seconds / cost[file]);
  assert.ok(Math.max(...ratios) / Math.min(...ratios) < 1.05, ratios.join(" "));
});
