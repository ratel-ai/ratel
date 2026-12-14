import assert from "node:assert/strict";
import { test } from "node:test";
import { formatAbsoluteInput, isRelativeExpression, parseTimeExpression } from "./time-expression";

/** RTL-25: the time picker's From and To, as Grafana reads them, always in UTC. */

const NOW = new Date("2026-12-10T15:47:12.345Z");
const at = (text: string, roundUp = false) =>
  parseTimeExpression(text, NOW, { roundUp })?.toISOString() ?? null;

test("now, and now plus or minus an amount of a unit", () => {
  assert.equal(at("now"), "2026-12-10T15:47:12.345Z");
  assert.equal(at("now-6h"), "2026-12-10T09:47:12.345Z");
  assert.equal(at("now-30m"), "2026-12-10T15:17:12.345Z");
  assert.equal(at("now-15s"), "2026-12-10T15:46:57.345Z");
  assert.equal(at("now-2d"), "2026-12-08T15:47:12.345Z");
  assert.equal(at("now-1w"), "2026-12-03T15:47:12.345Z");
  assert.equal(at("now-1M"), "2026-11-10T15:47:12.345Z");
  assert.equal(at("now-1y"), "2025-12-10T15:47:12.345Z");
  assert.equal(at("now+1h"), "2026-12-10T16:47:12.345Z");
  assert.equal(at(" now-6h "), "2026-12-10T09:47:12.345Z", "spaces around are fine");
  assert.equal(at("NOW-6H"), null, "units are case-sensitive: M is a month, m a minute");
});

test("a rounding unit goes to the start of the period, or to its end as a To", () => {
  assert.equal(at("now/d"), "2026-12-10T00:00:00.000Z");
  assert.equal(at("now/d", true), "2026-12-11T00:00:00.000Z", "To: the end, out of the range");
  assert.equal(at("now-1d/d"), "2026-12-09T00:00:00.000Z");
  assert.equal(at("now-1d/d", true), "2026-12-10T00:00:00.000Z");
  assert.equal(at("now/w"), "2026-12-07T00:00:00.000Z", "weeks start on Monday");
  assert.equal(at("now/M"), "2026-12-01T00:00:00.000Z");
  assert.equal(at("now-1M/M", true), "2026-12-01T00:00:00.000Z");
  assert.equal(at("now/y"), "2026-01-01T00:00:00.000Z");
  assert.equal(at("now/h"), "2026-12-10T15:00:00.000Z");
});

test("an absolute time is read as UTC, with or without seconds, or as an ISO instant", () => {
  assert.equal(at("2026-12-09 06:00"), "2026-12-09T06:00:00.000Z");
  assert.equal(at("2026-12-09 06:00:30"), "2026-12-09T06:00:30.000Z");
  assert.equal(at("2026-12-09"), "2026-12-09T00:00:00.000Z");
  assert.equal(at("2026-12-09T06:00:00.000Z"), "2026-12-09T06:00:00.000Z");
});

test("anything else is not a time", () => {
  for (const text of ["", "now-", "now-6x", "now--6h", "yesterday", "2026-13-01 00:00", "6h"])
    assert.equal(at(text), null, text);
});

test("relative expressions are told apart from absolute times", () => {
  assert.equal(isRelativeExpression("now-6h"), true);
  assert.equal(isRelativeExpression("now"), true);
  assert.equal(isRelativeExpression("2026-12-09 06:00"), false);
  assert.equal(isRelativeExpression("now-6x"), false);
});

test("an instant reads back in the fields' UTC format", () => {
  assert.equal(formatAbsoluteInput(new Date("2026-12-09T06:00:00.000Z")), "2026-12-09 06:00:00");
});

test("a month or a year back lands on the last day of a shorter month, as Grafana does", () => {
  const march31 = new Date("2026-03-31T12:00:00.000Z");
  assert.equal(parseTimeExpression("now-1M", march31)?.toISOString(), "2026-02-28T12:00:00.000Z");
  const leap = new Date("2028-02-29T12:00:00.000Z");
  assert.equal(parseTimeExpression("now-1y", leap)?.toISOString(), "2027-02-28T12:00:00.000Z");
});

test("an amount too large for a date is not a time", () => {
  assert.equal(at("now-999999999d"), null);
});
