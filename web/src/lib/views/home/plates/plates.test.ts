import assert from "node:assert/strict";
import { test } from "node:test";
import { PAPERS, type Paper } from "@ratel/design-system/paper";
import type { CardPicture } from "../pictures/choose";
import type { RingCase } from "../pictures/ring";
import { plateOf } from ".";
import type { PlateFrame } from "./frame";
import { inksOf, rgb } from "./inks";
import { type Line, POINT } from "./lines";
import type { Plate, PlateState, Region } from "./plate";
import { type PlatePicture, platePoints } from "./points";
import { engrave } from "./press";

const CARD: PlateFrame = {
  width: 408,
  height: 580,
  place: "card",
  words: { top: 54, bottom: 212 },
};
const SIDE: PlateFrame = { width: 208, height: 230, place: "side", words: { top: 0, bottom: 0 } };
const TOP: PlateFrame = { width: 576, height: 250, place: "top", words: { top: 0, bottom: 0 } };

test("ring: a full moon passes, a rim is only on a fixed one, an outline does not pass", () => {
  each(8, (random) => {
    const cases = Array.from({ length: 1 + Math.floor(random() * 40) }, () => pick(random, CASES));
    const [picture, paper] = [ringOf(cases), "indigo"] as const;
    const plate = plateOf(picture, CARD);
    const drawn = print(plate, paper);
    const points = platePoints(picture, CARD);
    const accent = linesOf(plate, "accent");
    assert.equal(accent.length, cases.filter((state) => state === "fixed").length);
    cases.forEach((state, index) => {
      const moon = points.moonAt(index);
      assert.ok(moon);
      const inside = share(drawn, { ...moon, r: moon.r * 0.55 });
      if (state === "fail") assert.ok(inside < 0.02, `case ${index} is empty: ${inside}`);
      else assert.ok(inside > 0.5, `case ${index} is full: ${inside}`);
      const rim = accent.some((line) => {
        const [x, y] = middleOf(line);
        return Math.hypot(x - moon.x, y - moon.y) < moon.r * 1.3;
      });
      assert.equal(rim, state === "fixed");
    });
  });
});

test("ring: over 40 cases a mark is a tick, over 120 an equal share of the cases", () => {
  const cases = [...many("fixed", 30), ...many("pass", 150), ...many("fail", 20)];
  const count = (some: RingCase[]) => {
    const plate = plateOf(ringOf(some), CARD);
    return ["accent", "plain"].map((ink) => linesOf(plate, ink as Line["ink"]).length);
  };
  assert.deepEqual(count(cases.slice(0, 100)), [30, 70]);
  assert.deepEqual(count(cases), [18, 90]);
  const points = (some: RingCase[]) => platePoints(ringOf(some), CARD);
  assert.ok(points(cases.slice(0, 100)).moonAt(99));
  assert.equal(points(cases.slice(0, 100)).moonAt(100), null);
  assert.equal(points(cases).moonAt(3), null, "no case has a mark of its own");
});

test("ring: a pointed moon, and one that the fix fills, change only what stands near them", () => {
  const plate = plateOf(ringOf([...many("fixed", 6), ...many("pass", 14)]), CARD);
  const [rest, near] = [{ pointed: null, filled: 6 }, plate.near(4)];
  assert.ok(near);
  for (const state of [
    { pointed: 4, filled: 6 },
    { pointed: null, filled: 4 },
  ]) {
    const [before, after] = [print(plate, "indigo", rest), print(plate, "indigo", state)];
    let changed = 0;
    for (let i = 3; i < before.data.length; i += 4) {
      const [a, b] = [before.data[i] as number, after.data[i] as number];
      if (Math.abs(a - b) < 3) continue;
      changed++;
      const [x, y] = [((i >> 2) % before.width) / 2, Math.floor((i >> 2) / before.width) / 2];
      const moons = state.filled === 4 ? [4, 5] : [4];
      assert.ok(
        moons.some((moon) => isIn(plate.near(moon), x, y)),
        `${x} ${y}`,
      );
    }
    assert.ok(changed > 100);
  }
  // A part of the picture has the pixels that the whole picture has there.
  const [whole, part] = [print(plate, "indigo", rest), print(plate, "indigo", rest, near)];
  for (let row = 0; row < part.height; row++) {
    for (let column = 0; column < part.width; column++) {
      const a = part.data[(row * part.width + column) * 4 + 3] as number;
      const at = (row + part.y) * whole.width + column + part.x;
      assert.ok(Math.abs(a - (whole.data[at * 4 + 3] as number)) <= 1);
    }
  }
});

test("mountains and sea: the front line passes through each reading and never over one", () => {
  each(12, (random) => {
    const values = Array.from({ length: 2 + Math.floor(random() * 40) }, () => random() * 90);
    const limit = random() < 0.5 ? null : { value: 40, side: "above" as const };
    const picture = hillsOf(values, { limit });
    const points = platePoints(picture, CARD);
    const front = linesOf(plateOf(picture, CARD), "accent", "ink").filter(
      (line) => line.hold === 1,
    );
    const spots = front.flatMap((line) => line.spots);
    const highest = Math.max(...values);
    values.forEach((value, index) => {
      const at = points.frontAt(index / (values.length - 1));
      assert.ok(at);
      assert.ok(Math.min(...spots.map(([x, y]) => Math.hypot(x - at.x, y - at.y))) <= 0.5);
      if (value !== highest) return;
      for (const [, y] of spots) assert.ok(y >= at.y - 0.6, "nothing over the highest reading");
    });
  });
});

test("sea: an alert whose limit is left out is the same water, with no limit and no foam", () => {
  const values = [3, 2, 4, 3, 21, 4, 3, 2];
  const water = hillsOf(values, { sea: true });
  const limited = hillsOf(values, { limit: { value: 12, side: "above" } });
  const front = (picture: PlatePicture) =>
    [0.1, 0.3, 0.57, 0.8].map((part) => platePoints(picture, CARD).frontAt(part)?.y);
  assert.deepEqual(front(water), front(limited));
  assert.notDeepEqual(front(water), front(hillsOf(values)), "the mountains of a chart");
  assert.equal(platePoints(water, CARD).limit, null);
  const accent = (picture: PlatePicture) => linesOf(plateOf(picture, CARD), "accent").length;
  assert.ok(accent(water) < accent(limited), "no line of a limit, and no foam");
});

test("sea: foam stands only where the value is on the wrong side of the limit", () => {
  each(8, (random) => {
    const count = pick(random, [7, 8, 24, 48, 168]);
    const side = pick(random, ["above", "below"] as const);
    const values = Array.from({ length: count }, () => (random() < 0.12 ? null : random()));
    values[0] = 0.4;
    values[count - 1] = 0.6;
    const picture = hillsOf(values, { limit: { value: 0.5, side }, gaps: "stop", max: 1 });
    const points = platePoints(picture, CARD);
    const limit = points.limit?.y ?? 0;
    const isBeyond = (y: number) => (side === "above" ? y < limit : y > limit);
    // The front line at each quarter of a px. In a gap it is not a value, so no foam stands there.
    const heights = Array.from({ length: 408 * 4 + 1 }, (_, i) => points.frontAt(i / 1632)?.y ?? 0);
    const isWrong = heights.map((y, i) => {
      const at = (i / 1632) * (count - 1);
      const isKnown = [Math.floor(at), Math.ceil(at)].every((index) => values[index] !== null);
      return isKnown && isBeyond(side === "above" ? y - 1 : y + 1);
    });
    // A reading alone is a dot.
    const dots = values.flatMap((value, i) => (value === null ? [] : [(i / (count - 1)) * 408]));
    let foam = 0;
    for (const [x, y] of pixelsOf(print(plateOf(picture, CARD), "indigo"), PAPERS.indigo.accent)) {
      // The line of the limit, and the edge of a dot whose reading is just on the wrong side of it.
      if (Math.abs(y - limit) < 3.2) continue;
      foam++;
      assert.ok(isBeyond(y), "on the wrong side of the line");
      const reach = side === "above" ? 8 : 3;
      const near = isWrong.slice(Math.max(0, (x - reach) * 4), (x + reach) * 4 + 1);
      const isDot = dots.some((at) => Math.abs(at - x) <= 3.2);
      assert.ok(isDot || near.includes(true), `foam at ${x} ${y}`);
      // A claw bends to the right over the fall of its wave. The front line has a width at both sides.
      // A needle is steep, so the steps are small; a reading alone is a dot of 2.6 px.
      if (side === "below") continue;
      const beside = heights.slice(Math.max(0, (x - 21) * 4), (x + 3) * 4 + 1);
      assert.ok(y > Math.min(...beside) - 3.5, `${x} ${y} is over the data`);
    }
    assert.ok(foam > 0);
  });
  // A rate with a wide gap over its limit: the water stops there, and the foam too.
  const gap = [0.9, 0.85, 0.9, null, null, null, null, null, 0.9, 0.88, 0.9];
  const over = hillsOf(gap, { limit: { value: 0.4, side: "above" }, gaps: "stop", max: 1 });
  const limit = platePoints(over, CARD).limit?.y ?? 0;
  for (const [x, y] of pixelsOf(print(plateOf(over, CARD), "indigo"), PAPERS.indigo.accent)) {
    if (Math.abs(y - limit) >= 2) assert.ok(x < 84 || x > 324, `foam in the gap at ${x} ${y}`);
  }
  // A limit that nothing reached has no foam.
  const calm = plateOf(
    hillsOf([1, 3, 2, 4], { limit: { value: 9, side: "above" }, max: 12 }),
    CARD,
  );
  assert.equal(linesOf(calm, "accent").length, 1, "only the limit");
});

test("tunnels: each step starts and ends at its real time, and the accent has the marked ones", () => {
  each(20, (random) => {
    const steps = Array.from({ length: 1 + Math.floor(random() * 60) }, () => {
      const from = random() * 0.9;
      return { from, to: from + random() * (1 - from), marked: random() < 0.3 };
    });
    const plate = plateOf({ kind: "tunnel", steps }, CARD);
    const rooms = linesOf(plate, "accent", "plain").filter(
      ({ spots }) => new Set(spots.map(([, y]) => y)).size === 1,
    );
    assert.equal(rooms.length, steps.length);
    const [left, wide] = [408 * 0.075, 408 * 0.85];
    steps.forEach(({ from, to, marked }, index) => {
      const { spots, ink } = rooms[index] as Drawn;
      assert.equal(ink, marked ? "accent" : "plain");
      assert.ok(Math.abs((spots[0]?.[0] ?? 0) - left - from * wide) < 0.1);
      const end = Math.max(from * wide + 3, to * wide);
      assert.ok(Math.abs((spots.at(-1)?.[0] ?? 0) - left - end) < 0.1);
      const above = rooms[index - 1]?.spots[0]?.[1] ?? 0;
      assert.ok((spots[0]?.[1] ?? 0) > above, "under the step before it");
    });
  });
});

test("reeds: one for each run, as tall as its time, at its time, in the accent when it failed", () => {
  each(12, (random) => {
    const runs = Array.from({ length: 1 + Math.floor(random() * 25) }, (_, index) => ({
      durationMs: random() < 0.1 ? 0 : random() * 9000,
      failed: random() < 0.3,
      startedAt: new Date(Date.UTC(2026, 0, 1) + index * 864e5).toISOString(),
    }));
    const reeds = tipsOf(plateOf({ kind: "stems", runs }, CARD));
    assert.equal(reeds.length, runs.length);
    const longest = Math.max(1, ...runs.map((run) => run.durationMs));
    const [base, top] = [0.76 * 368, 0.2 * 368];
    const byFoot = [...reeds].sort((a, b) => a.foot - b.foot);
    runs.forEach(({ durationMs, failed }, index) => {
      const reed = byFoot[index] as (typeof reeds)[number];
      const high = Math.max(8, (durationMs / longest) * (base - top));
      assert.ok(Math.abs(base - reed.tip - high) < 0.6, "as tall as its time, and never nothing");
      assert.equal(reed.ink, failed ? "accent" : "plain");
      const wide = 408 - 2 * 408 * 0.09;
      const place = runs.length > 1 ? index / (runs.length - 1) : 0.5;
      assert.ok(Math.abs(reed.foot - 408 * 0.09 - place * wide) < 0.6, "at its time");
    });
  });
});

test("reeds: runs of the same hour stand beside each other, in the order of their time", () => {
  const minutes = [0, 9000, 9001, 9002, 9003];
  const runs = [4, 1, 3, 0, 2].map((order) => ({
    durationMs: 1000 * (order + 1),
    failed: false,
    startedAt: new Date(Date.UTC(2026, 0, 1) + (minutes[order] as number) * 6e4).toISOString(),
  }));
  const reeds = tipsOf(plateOf({ kind: "stems", runs }, CARD)).sort((a, b) => a.foot - b.foot);
  for (const [index, reed] of reeds.entries()) {
    const next = reeds[index + 1];
    if (next) assert.ok(next.foot - reed.foot >= 14.9 && next.tip < reed.tip);
  }
});

test("calm water: the limit stands where it stands in a sea, and with no limit there is no accent", () => {
  const plain = (limit: number | null): PlatePicture => ({ kind: "plain", limit });
  for (const frame of [CARD, SIDE, TOP]) {
    const sea = hillsOf([0.2, 0.9], { limit: { value: 0.6, side: "above" }, max: 1 });
    assert.equal(platePoints(plain(0.6), frame).limit?.y, platePoints(sea, frame).limit?.y);
    assert.equal(linesOf(plateOf(plain(0.6), frame), "accent").length, 1);
    assert.equal(linesOf(plateOf(plain(null), frame), "accent").length, 0);
  }
});

test("sea: a wave has four claws at most, near its top, each one smaller than the one before", () => {
  for (const values of [
    [3, 2, 4, 3, 21, 4, 3, 2],
    Array.from({ length: 168 }, (_, hour) => (hour === 80 ? 25 : hour % 9 === 0 ? 5 : null)),
  ]) {
    const picture = hillsOf(values, { limit: { value: 9, side: "above" } });
    // The front line and the limit are whole; a claw is a line of ten points.
    const claws = linesOf(plateOf(picture, CARD), "accent").filter(
      ({ spots }) => spots.length === 10,
    );
    assert.ok(claws.length > 0 && claws.length <= 4);
    const long = claws.map(({ spots }) =>
      spots.reduce((sum, [x, y], i) => {
        const [fromX, fromY] = spots[Math.max(0, i - 1)] as [number, number];
        return sum + Math.hypot(x - fromX, y - fromY);
      }, 0),
    );
    assert.deepEqual(
      long,
      [...long].sort((a, b) => b - a),
    );
  }
});

test("ring: each star is 12 px or more from the edges", () => {
  for (const frame of [CARD, SIDE, TOP, { ...CARD, width: 330, height: 470 }]) {
    const stars = plateOf(PICTURES.ring as PlatePicture, frame)
      .layers({ pointed: null, filled: 6 })
      .flatMap(({ list, points }) =>
        list
          .filter((line) => line.mode === "rule" && line.hold === 0)
          .map((line) => points.subarray(line.from * POINT, line.to * POINT)),
      );
    assert.ok(stars.length > 0);
    for (const star of stars) {
      for (let i = 0; i < star.length; i += POINT) {
        const [x, y] = [star[i] as number, star[i + 1] as number];
        assert.ok(x >= 11.9 && x <= frame.width - 11.9, `${x}`);
        assert.ok(y >= 11.9 && y <= frame.height - 11.9, `${y}`);
      }
    }
  }
});

test("each picture leaves the place of the words free, and a third of its paper bare", () => {
  for (const [name, picture] of Object.entries(PICTURES)) {
    const drawn = print(plateOf(picture, CARD), PAPER_OF[name] ?? "teal");
    for (let i = 3; i < drawn.data.length; i += 4) {
      if ((drawn.data[i] as number) < 40) continue;
      const y = Math.floor((i >> 2) / drawn.width) / 2;
      assert.ok(y > 44 && y < 580 - 212 + 10, `${name}: ink at ${y}`);
    }
    const bare = 1 - share(drawn, { x: 204, y: 211, r: 157 });
    assert.ok(bare > 0.33, `${name}: ${bare} of the paper is bare`);
  }
});

test("ring: one or two moons give the sky no more light than three", () => {
  const brightest = (count: number) => {
    const [sky] = plateOf(ringOf(many("pass", count)), CARD).layers({ pointed: null, filled: 0 });
    assert.ok(sky);
    const lights = Array.from({ length: sky.list.at(-1)?.to ?? 0 }, (_, i) => at(sky.points, i, 3));
    return Math.max(
      ...lights.filter((_, i) =>
        sky.list.some((line) => line.mode === "tone" && i >= line.from && i < line.to),
      ),
    );
  };
  for (const count of [1, 2]) assert.ok(brightest(count) <= brightest(3) + 0.05);
});

test("each picture is whole with edge data", () => {
  const edges = [[5], [0, 0], [null, 3, null], [-4, 9]].flatMap((values) => [
    hillsOf(values, { gaps: "stop" }),
    hillsOf(values, { limit: { value: 0, side: "above" } }),
    hillsOf(values, { limit: { value: 99, side: "below" }, gaps: "stop" }),
  ]);
  for (const count of [1, 2, 3, 41, 121]) checkLines(ringOf(many("pass", count)), CARD);
  for (const picture of edges) checkLines(picture, CARD);
  checkLines({ kind: "tunnel", steps: [{ from: 0, to: 0, marked: true }] }, CARD);
  checkLines({ kind: "stems", runs: [{ durationMs: 0, failed: true }] }, CARD);
});

test("each picture is whole in each size, also in a place that is still opening", () => {
  const opening = [1, 15, 39, 48].map((width) => ({ ...SIDE, width, height: 580 }));
  for (const frame of [SIDE, TOP, ...opening]) {
    for (const picture of Object.values(PICTURES)) checkLines(picture, frame);
    checkLines(ringOf(many("pass", 3)), frame);
  }
});

test("the same data, size and paper give the same pixels, in each place", () => {
  for (const frame of [CARD, SIDE, TOP]) {
    for (const [name, picture] of Object.entries(PICTURES)) {
      const [a, b] = [0, 1].map(
        () => print(plateOf(picture, frame), PAPER_OF[name] ?? "teal").data,
      );
      assert.ok(a && b && Buffer.from(a.buffer).equals(Buffer.from(b.buffer)), name);
    }
  }
});

/* Helpers ---------------------------------------------------------------------------------------- */

const CASES: readonly RingCase[] = ["pass", "fixed", "fail"];
const PAPER_OF: Record<string, Paper> = { ring: "indigo", sea: "coral", tunnel: "evergreen" };
const PICTURES: Record<string, PlatePicture> = {
  ring: ringOf([...many("fixed", 6), ...many("pass", 11), ...many("fail", 3)]),
  mountains: hillsOf([3, 2, 4, 3, 21, 4, 3, 2]),
  sea: hillsOf([3, 2, 4, 3, 21, 4, 3, 2], { limit: { value: 12, side: "above" } }),
  water: hillsOf([3, 2, 4, 3, 21, 4, 3, 2], { sea: true }),
  tunnel: {
    kind: "tunnel",
    steps: [
      { from: 0, to: 0.3, marked: false },
      { from: 0.3, to: 0.8, marked: true },
      { from: 0.8, to: 1, marked: false },
    ],
  },
  reeds: { kind: "stems", runs: [3, 9, 5].map((s) => ({ durationMs: s * 1000, failed: s > 8 })) },
  calm: { kind: "plain", limit: 0.6 },
  rosette: { kind: "rosette" },
};

function ringOf(cases: RingCase[]): CardPicture {
  const count = (state: RingCase) => cases.filter((one) => one === state).length;
  return { kind: "ring", cases, passed: cases.length - count("fail"), fixed: count("fixed") };
}

function hillsOf(
  values: (number | null)[],
  over: Partial<Extract<CardPicture, { kind: "hills" }>> = {},
): CardPicture {
  const max = Math.max(...values.map((value) => value ?? 0), over.limit?.value ?? 0);
  return { kind: "hills", values, max, limit: null, gaps: "fall", ...over };
}

function many(state: RingCase, count: number): RingCase[] {
  return Array.from({ length: count }, () => state);
}

type Drawn = Pick<Line, "ink" | "hold"> & { spots: [number, number][] };

/** The lines of a plate that have one of these inks. */
function linesOf(plate: Plate, ...inks: Line["ink"][]): Drawn[] {
  return plate.layers({ pointed: null, filled: plate.fills }).flatMap(({ list, points }) =>
    list
      .filter((line) => line.mode !== "tone" && inks.includes(line.ink))
      .map(({ ink, hold, from, to }) => ({
        ink,
        hold,
        spots: Array.from({ length: to - from }, (_, i): [number, number] => {
          const at = (from + i) * POINT;
          return [points[at] as number, points[at + 1] as number];
        }),
      })),
  );
}

const at = (points: ArrayLike<number>, index: number, part: number) =>
  points[index * POINT + part] as number;

/** Each point has a place, and a line of the sky never goes across the free centre of a ring. */
function checkLines(picture: PlatePicture, frame: PlateFrame): void {
  const plate = plateOf(picture, frame);
  for (const { list, points } of plate.layers({ pointed: 0, filled: 0.5 })) {
    const used = points.subarray(0, (list.at(-1)?.to ?? 0) * POINT);
    assert.ok(used.every(Number.isFinite), `${JSON.stringify(picture)} at ${frame.width}`);
    if (picture.kind !== "ring") continue;
    for (const line of list.filter(({ mode }) => mode === "tone")) {
      for (let i = line.from + 1; i < line.to; i++) {
        const x = at(points, i, 0) - at(points, i - 1, 0);
        const y = at(points, i, 1) - at(points, i - 1, 1);
        assert.ok(Math.hypot(x, y) < 40, `${picture.cases.length} cases at ${frame.width}`);
      }
    }
  }
}

const middleOf = ({ spots }: Drawn) => spots[spots.length >> 1] as [number, number];

/** The reeds of a plate: a stalk starts at the foot, and all to the next stalk belongs to it. */
function tipsOf(plate: Plate) {
  const reeds: { foot: number; tip: number; ink: Line["ink"] }[] = [];
  for (const { ink, spots } of linesOf(plate, "accent", "plain")) {
    const foot = spots[0] as [number, number];
    const tip = Math.min(...spots.map(([, y]) => y));
    const last = reeds.at(-1);
    if (spots.length === 19) reeds.push({ foot: foot[0], tip, ink });
    else if (last) last.tip = Math.min(last.tip, tip);
  }
  return reeds;
}

type Printed = {
  data: Uint8ClampedArray<ArrayBuffer>;
  width: number;
  height: number;
  x: number;
  y: number;
};

function print(plate: Plate, paper: Paper, state?: PlateState, region?: Region): Printed {
  const { window, quiet } = plate.setting;
  const whole = window.y + window.h + (quiet.length > 1 ? 212 : 0) + 20;
  const size = region ? Math.ceil(region.r * 4) : 0;
  const [x, y] = region
    ? [region.x - region.r, region.y - region.r].map((from) => Math.max(0, Math.floor(from * 2)))
    : [0, 0];
  const width = Math.min(size || 1e6, window.w * 2 - (x as number));
  const height = Math.min(size || 1e6, Math.ceil(whole) * 2);
  const data = new Uint8ClampedArray(width * height * 4);
  const to = { data, width, height, x: x as number, y: y as number };
  for (const lines of plate.layers(state ?? { pointed: null, filled: plate.fills })) {
    engrave({ ...to, density: 2 }, lines, inksOf(PAPERS[paper]), plate.setting);
  }
  return to;
}

/** How much of a round place has ink. */
function share({ data, width }: Printed, { x, y, r }: Region): number {
  let [ink, all] = [0, 0];
  for (let row = Math.ceil((y - r) * 2); row < (y + r) * 2; row++) {
    for (let column = Math.ceil((x - r) * 2); column < (x + r) * 2; column++) {
      if (Math.hypot(column / 2 - x, row / 2 - y) > r) continue;
      ink += (data[(row * width + column) * 4 + 3] as number) / 255;
      all++;
    }
  }
  return ink / all;
}

/** The places that a color covers in full, in CSS px. */
function pixelsOf({ data, width }: Printed, color: string): [number, number][] {
  const [r, g, b] = rgb(color);
  const found: [number, number][] = [];
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] !== r || data[i + 1] !== g || data[i + 2] !== b || (data[i + 3] ?? 0) < 90)
      continue;
    found.push([((i >> 2) % width) / 2, Math.floor((i >> 2) / width) / 2]);
  }
  return found;
}

const isIn = (region: Region | null, x: number, y: number) =>
  region !== null && Math.abs(x - region.x) <= region.r && Math.abs(y - region.y) <= region.r;

const pick = <T>(random: () => number, options: readonly T[]) =>
  options[Math.floor(random() * options.length)] as T;

/** The same shapes on each run. */
function each(times: number, check: (random: () => number) => void): void {
  let state = 17;
  const random = () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
  for (let turn = 0; turn < times; turn++) check(random);
}
