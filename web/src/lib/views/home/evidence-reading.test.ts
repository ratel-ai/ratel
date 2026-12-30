import assert from "node:assert/strict";
import { test } from "node:test";
import {
  chartForm,
  chartNote,
  factFigure,
  figureParts,
  gridUpTo,
  limitFits,
  limitReading,
  timeTicks,
  valueTicks,
  wholeOnly,
  wrongSideNote,
} from "./evidence-reading";

const days = (count: number, last = "2026-12-30") =>
  Array.from({ length: count }, (_, index) =>
    new Date(Date.parse(`${last}T00:00:00Z`) - (count - 1 - index) * 86_400_000).toISOString(),
  );
const hours = (count: number, first: string) =>
  Array.from({ length: count }, (_, index) =>
    new Date(Date.parse(first) + index * 3_600_000).toISOString(),
  );
const plain = (text: string | null | undefined) => text?.replaceAll("\u00a0", " ");

test("a figure is its number and its unit, and a sign or a suffix stays on the number", () => {
  const parts = (text: string) => figureParts(text).map(({ value, unit }) => [value, unit]);
  assert.deepEqual(parts("3.8\u00a0s"), [["3.8", "s"]]);
  assert.deepEqual(parts("1\u00a0min 20\u00a0s"), [
    ["1", "min"],
    ["20", "s"],
  ]);
  assert.deepEqual(parts("$3.20"), [["$3.20", null]]);
  assert.deepEqual(parts("12.4K"), [["12.4K", null]]);
});

test("a fact that is a short figure is told apart from words", () => {
  const parts = (text: string) => {
    const figure = factFigure(text);
    return figure && [figure.value, figure.unit];
  };
  assert.deepEqual(parts("18"), ["18", null]);
  assert.deepEqual(parts("0 calls"), ["0", "calls"]);
  assert.deepEqual(parts("1,284"), ["1,284", null]);
  assert.deepEqual(parts("-3.4%"), ["-3.4%", null]);
  assert.deepEqual(parts("$26.42"), ["$26.42", null]);
  assert.deepEqual(parts("2.6\u00a0s"), ["2.6", "s"]);
  assert.deepEqual(parts("12.4K tokens"), ["12.4K", "tokens"]);
  for (const words of [
    "Monday",
    "3 of 14",
    "1.2 s to 3.8 s",
    "2026-12-30",
    "gpt-4o",
    "4 people asked for a refund twice",
    "",
  ]) {
    assert.equal(factFigure(words), null, words);
  }
});

test("the note says the last reading, and its change from the first one of the chart", () => {
  const note = (values: (number | null)[], more = {}) => {
    const read = chartNote({
      values,
      buckets: days(values.length, "2026-12-30"),
      bucket: "day",
      unit: "ms",
      what: "p95",
      ...more,
    });
    return read && [plain(read.figure), read.what, plain(read.change)];
  };
  assert.deepEqual(note([1200, 2000, 1500, 3000, 2500, 3900, 4400, 3800]), [
    "3.8 s",
    "p95, Wed 30",
    "2.6 s more than on Wed 23",
  ]);
  assert.deepEqual(note([null, 3800, 1200, null]), [
    "1.2 s",
    "p95, Tue 29",
    "2.6 s less than on Mon 28",
  ]);
  assert.deepEqual(note([5, 9, 5]), ["5 ms", "p95, Wed 30", "The same as on Mon 28"]);
  assert.deepEqual(note([null, 5, null]), ["5 ms", "p95, Tue 29", "The only reading"]);
  assert.deepEqual(note([0.021, 0.034], { unit: "ratio", what: "Rate" }), [
    "3.4%",
    "Rate, Wed 30",
    "1.3 points more than on Tue 29",
  ]);
  const point = note([0.02, 0.03], { unit: "ratio", what: "Rate" });
  assert.equal(point?.[2], "1 point more than on Tue 29");
  const half = note([0.02, 0.015], { unit: "ratio", what: "Rate" });
  assert.equal(half?.[2], "0.5 points less than on Tue 29");
  assert.equal(note([null, null]), null);
});

test("a change too small for its unit is no change, and an hour has its time", () => {
  const cents = chartNote({
    values: [3.201, 3.203],
    buckets: hours(2, "2026-12-30T10:00:00Z"),
    bucket: "hour",
    unit: "usd",
    what: "Total",
  });
  assert.equal(cents?.what, "Total, Wed 30, 11:00 UTC");
  assert.equal(cents?.change, "About the same as on Wed 30, 10:00 UTC");
});

test("the days on the wrong side of a limit count one time each", () => {
  // Two readings over 40 on the first day, one on the third. 40 itself is not over it.
  const values = [10, 41, 58, ...Array<number>(21).fill(40), ...Array<null>(24).fill(null), 43, 12];
  const read = limitReading({
    values,
    buckets: hours(values.length, "2026-12-16T00:00:00Z"),
    bucket: "hour",
    threshold: 40,
    below: false,
  });
  assert.deepEqual(read, {
    wrongDays: 2,
    extreme: { value: 58, at: "Wed 16, 02:00 UTC" },
  });
  assert.deepEqual(
    limitReading({
      values: [5, null, 2],
      buckets: days(3),
      bucket: "day",
      threshold: 3,
      below: true,
    }),
    { wrongDays: 1, extreme: { value: 2, at: "Wed 30" } },
  );
  assert.equal(
    limitReading({ values: [null], buckets: days(1), bucket: "day", threshold: 3, below: true })
      .extreme,
    null,
  );
  const words = (wrongDays: number, below = false) =>
    wrongSideNote({ wrongDays, below, buckets: hours(168, "2026-12-23T13:00:00Z") });
  assert.equal(words(3), "days over the limit in the last 7 days");
  assert.equal(words(1, true), "day under the limit in the last 7 days");
  // 7 times 24 hours touch 8 dates.
  assert.equal(words(8), "days over the limit since Wed 23");
});

test("a count of the day so far is no drop from a full day", () => {
  const note = (values: number[], more = {}) => {
    const read = chartNote({
      values,
      buckets: days(values.length),
      bucket: "day",
      unit: "count",
      what: "Traces",
      soFar: { now: new Date("2026-12-30T07:00:00Z") },
      ...more,
    });
    return [read?.figure, read?.what, read?.change];
  };
  assert.deepEqual(note([2400, 2300, 100]), ["100", "Traces, Wed 30 so far", "2,300 on Tue 29"]);
  assert.deepEqual(note([100]), ["100", "Traces, Wed 30 so far", "The only reading"]);
  assert.deepEqual(note([2400, 2300, 100], { soFar: null }), [
    "100",
    "Traces, Wed 30",
    "2,300 less than on Mon 28",
  ]);
  const over = { soFar: { now: new Date("2026-12-31T07:00:00Z") } };
  assert.equal(note([2400, 100], over)[1], "Traces, Wed 30", "that day is over");
});

test("a count has a limit only on readings of the same time as the alert", () => {
  const fits = (
    aggregation: "count" | "sum" | "p95" | "rate",
    bucket: "hour" | "day",
    minutes: number,
  ) => limitFits({ aggregation, bucket, windowMinutes: minutes });
  assert.equal(fits("count", "hour", 60), true);
  assert.equal(fits("count", "hour", 5), false, "an hour holds 12 windows");
  assert.equal(fits("sum", "day", 60), false);
  assert.equal(fits("sum", "day", 1440), true);
  assert.equal(fits("p95", "hour", 5), true, "a latency does not add up");
  assert.equal(fits("rate", "day", 60), true);
});

test("a part of an hour or a day is not under a limit from below", () => {
  const window = { since: "2026-12-23T14:05:00.000Z", until: "2026-12-30T14:05:00.000Z" };
  const steady = Array<number>(169).fill(120);
  const values = [110, ...steady.slice(2), 10];
  const buckets = hours(169, "2026-12-23T14:00:00Z");
  const whole = wholeOnly({ values, buckets, bucket: "hour", ...window });
  assert.deepEqual([whole[0], whole[1], whole[167], whole[168]], [null, 120, 120, null]);
  const read = { buckets, bucket: "hour" as const, threshold: 60, below: true };
  assert.equal(limitReading({ ...read, values: whole }).wrongDays, 0);
  assert.equal(limitReading({ ...read, values }).wrongDays, 1);
  // A window that starts with its first bucket, and a last bucket that is over, are whole.
  const midnights = { since: "2026-12-24T00:00:00.000Z", until: "2026-12-31T00:00:00.000Z" };
  assert.deepEqual(
    wholeOnly({ values: [1, 2, 3, 4, 5, 6, 7], buckets: days(7), bucket: "day", ...midnights }),
    [1, 2, 3, 4, 5, 6, 7],
  );
});

test("a chart is needles when its readings are alone, or its line is in many short pieces", () => {
  const form = (values: (number | null)[]) => chartForm(values);
  assert.equal(form([1, 2, 3, 4]), "curve");
  assert.equal(form([1, 2, null, 4, null, 5, 6]), "curve", "one of five is alone");
  assert.equal(form([1, null, 2, null, 3]), "needles");
  assert.equal(form([1, null, 2, 3, null, 4]), "curve", "half of them is not most");
  assert.equal(form([null, 3, null]), "needles");
  const pieces = (count: number, size: number) =>
    Array.from({ length: count }, () => [...Array<number>(size).fill(2), null]).flat();
  assert.equal(form(pieces(8, 2)), "needles", "eight pairs of hours");
  assert.equal(form(pieces(3, 2)), "curve", "a few pieces still read as a line");
  assert.equal(form(pieces(8, 12)), "curve", "the working hours of each day");
  assert.equal(form([null, null]), "curve");
  assert.equal(form([]), "curve");
});

test("each line of the grid has a label of its own", () => {
  const labels = (max: number, unit: Parameters<typeof valueTicks>[1]) =>
    valueTicks(max, unit).map(({ label }) => plain(label));
  assert.deepEqual(labels(5000, "ms"), ["0", "1 s", "2 s", "3 s", "4 s", "5 s"]);
  assert.deepEqual(labels(2, "count"), ["0", "1", "2"]);
  assert.deepEqual(labels(1, "count"), ["0", "1"]);
  assert.deepEqual(labels(1, "ratio"), ["0", "20%", "40%", "60%", "80%", "100%"]);
  assert.deepEqual(labels(0.01, "usd"), ["0", "$0.01"]);
  // A time over a minute has round steps too, inside the same scale.
  assert.deepEqual(labels(200_000, "ms"), ["0", "1 min", "2 min", "3 min"]);
  for (const unit of ["count", "ratio", "ms", "tokens", "usd", "score", "number"] as const) {
    for (let exp = -4; exp <= 9; exp++) {
      for (const step of [1, 2, 5]) {
        const max = step * 10 ** exp;
        const ticks = valueTicks(max, unit);
        assert.equal(new Set(ticks.map(({ label }) => label)).size, ticks.length, `${max} ${unit}`);
        assert.ok(ticks.length <= 6 && ticks.every(({ value }) => value <= max * 1.0001));
      }
    }
  }
});

test("the scale ends at the first line of the grid over what the chart shows", () => {
  const top = (max: number, peak: number, unit: Parameters<typeof valueTicks>[1] = "count") =>
    gridUpTo({ scaleMax: max, peak, unit }).top;
  assert.equal(top(100, 58), 60);
  assert.equal(top(100, 60), 60);
  assert.equal(top(5000, 4400, "ms"), 5000);
  assert.equal(top(5, 3.2, "score"), 5, "a score keeps its whole scale");
  assert.equal(top(1, 0), 1, "zeros keep a scale");
  // The steps of a long time do not end at the top of the scale: nothing is over the last line.
  assert.equal(top(200_000, 190_000, "ms"), 200_000);
  assert.deepEqual(gridUpTo({ scaleMax: 100, peak: 58, unit: "count" }).ticks.at(-1), {
    value: 60,
    label: "60",
  });
});

test("the dates keep the last one, and today has its word", () => {
  const now = new Date("2026-12-30T12:00:00Z");
  const labels = (buckets: string[], bucket: "day" | "hour", target: number) =>
    timeTicks({ buckets, bucket, target, now }).map(({ label }) => label);
  assert.deepEqual(labels(days(8), "day", 4), ["Dec 24", "Dec 26", "Dec 28", "Today"]);
  assert.deepEqual(labels(days(3, "2026-12-20"), "day", 7), ["Dec 18", "Dec 19", "Dec 20"]);
  assert.deepEqual(labels(hours(50, "2026-12-28T12:00:00Z"), "hour", 7), ["Dec 29", "Today"]);
});
