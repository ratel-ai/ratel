import assert from "node:assert/strict";
import { test } from "node:test";
import { bucketOffset, cursorAfter } from "./chart-model";

const HOURS = ["2026-11-24T10:00:00.000Z", "2026-11-24T11:00:00.000Z", "2026-11-24T12:00:00.000Z"];

test("a time is placed in its bucket, as a share of the buckets from the first start", () => {
  assert.equal(bucketOffset(HOURS, "hour", new Date("2026-11-24T10:00:00Z")), 0);
  assert.equal(bucketOffset(HOURS, "hour", new Date("2026-11-24T11:30:00Z")), 1.5);
  assert.equal(
    bucketOffset(HOURS, "hour", new Date("2026-11-24T12:59:59.999Z")),
    2 + 3_599_999 / 3_600_000,
  );
  const days = ["2026-11-23T00:00:00.000Z", "2026-11-24T00:00:00.000Z"];
  assert.equal(bucketOffset(days, "day", new Date("2026-11-24T06:00:00Z")), 1.25);
});

test("a time outside the buckets has no place", () => {
  assert.equal(bucketOffset(HOURS, "hour", new Date("2026-11-24T09:59:59Z")), null);
  assert.equal(bucketOffset(HOURS, "hour", new Date("2026-11-24T13:00:00Z")), null);
  assert.equal(bucketOffset([], "hour", new Date("2026-11-24T10:00:00Z")), null);
});

test("the keys read a chart from its last bucket, and stop at its ends", () => {
  assert.equal(cursorAfter("ArrowLeft", null, 6), 6);
  assert.equal(cursorAfter("ArrowLeft", 6, 6), 5);
  assert.equal(cursorAfter("ArrowLeft", 0, 6), 0);
  assert.equal(cursorAfter("ArrowRight", 6, 6), 6);
  assert.equal(cursorAfter("Home", 4, 6), 0);
  assert.equal(cursorAfter("End", null, 6), 6);
  assert.equal(cursorAfter("Enter", 4, 6), null);
});
