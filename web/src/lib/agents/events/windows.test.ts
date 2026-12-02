import assert from "node:assert/strict";
import { test } from "node:test";
import { closedWindows, windowStart } from "./windows";

const at = (time: string) => new Date(`2026-11-30T${time}:00Z`);

test("only the windows that ended by now, aligned to the quarter hour", () => {
  const windows = closedWindows(at("09:05"), at("09:50"));
  assert.deepEqual(
    windows.map((w) => [w.start.toISOString(), w.end.toISOString()]),
    [
      ["2026-11-30T09:15:00.000Z", "2026-11-30T09:30:00.000Z"],
      ["2026-11-30T09:30:00.000Z", "2026-11-30T09:45:00.000Z"],
    ],
  );
});

test("a window that ends exactly now is closed; a since on a boundary starts there", () => {
  const windows = closedWindows(at("09:00"), at("09:30"));
  assert.equal(windows.length, 2);
  assert.equal(windows[0].start.toISOString(), "2026-11-30T09:00:00.000Z");
});

test("the window of a time", () => {
  assert.equal(windowStart(at("09:44")).toISOString(), "2026-11-30T09:30:00.000Z");
});
