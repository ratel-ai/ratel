import assert from "node:assert/strict";
import { test } from "node:test";
import { hills, plain } from "./hills";
import { type RingCase, ring } from "./ring";
import { stems } from "./stems";
import { tunnel } from "./tunnel";

/** The path text of one picture, at most. */
const MOST = 25_000;
const HILLS = { w: 431, top: 8, base: 96, floor: 140 };
const near = (a: number, b: number, off = 0.2) => Math.abs(a - b) <= off;

test("hills: the front line passes through each reading, and never over the highest one", () => {
  each((random) => {
    const values = Array.from({ length: 2 + Math.floor(random() * 200) }, () => random() * 90);
    const max = Math.max(...values);
    const drawn = hills({ values, max, box: HILLS });
    const [line] = shapes(drawn.line);
    assert.ok(line);
    drawn.readings.forEach((reading, index) => {
      assert.ok(reading);
      const share = (values[index] ?? 0) / max;
      assert.ok(near(reading.y, HILLS.base - share * (HILLS.base - HILLS.top)), "from zero");
      assert.ok(distance(line, reading) <= 1.6, `reading ${index} is on the line`);
    });
    for (const [, y] of line) assert.ok(y >= HILLS.top - 2 && y <= HILLS.base + 2);
  });
});

test("hills: beside a time with no reading the front line goes down to the plain and ends", () => {
  const { line, readings } = hills({ values: [4, 5, null, null, 6, 3], max: 6, box: HILLS });
  assert.equal(shapes(line).length, 2);
  assert.equal(readings.filter((reading) => reading === null).length, 2);
  const inGap = shapes(line)
    .flat()
    .filter(([x]) => x > 431 / 5 + 18 && x < (431 * 4) / 5 - 18);
  assert.equal(inGap.length, 0);
  // A reading alone is a peak: from the plain, to its height, and back.
  const alone = hills({ values: [null, null, 6, null, null], max: 6, box: HILLS });
  const [peak] = shapes(alone.line);
  assert.ok(peak && distance(peak, { x: 215.5, y: HILLS.top }) <= 1.6);
  assert.ok(peak.filter(([, y]) => near(y, HILLS.base, 2)).length >= 2);
});

test("hills: what is on the wrong side of the limit is solid, on the side that the rule names", () => {
  each((random) => {
    const values = Array.from({ length: 3 + Math.floor(random() * 60) }, () => random() * 50);
    for (const side of ["above", "below"] as const) {
      const { over, limitY } = hills({ values, max: 50, box: HILLS, limit: { value: 30, side } });
      assert.ok(limitY !== null && near(limitY, 96 - 0.6 * 88));
      for (const [, y] of shapes(over).flat()) {
        assert.ok(side === "above" ? y <= limitY + 0.1 : y >= limitY - 0.1);
      }
      const crossed = values.some((value) => (side === "above" ? value > 31 : value < 29));
      if (crossed) assert.notEqual(over, "");
      if (!values.some((value) => (side === "above" ? value > 30 : value < 30))) {
        assert.equal(over, "");
      }
    }
  });
});

test("hills that stop at a gap have no line and no solid part over a time with no reading", () => {
  each((random) => {
    const count = 3 + Math.floor(random() * 80);
    const values = Array.from({ length: count }, () => (random() < 0.4 ? null : random()));
    const step = HILLS.w / (count - 1);
    const known = (x: number) => {
      const [a, b] = [Math.floor(x / step + 0.01), Math.ceil(x / step - 0.01)];
      return (values[a] ?? null) !== null && (values[b] ?? null) !== null;
    };
    for (const side of ["above", "below"] as const) {
      const limit = { value: 0.7, side };
      const drawn = hills({ values, max: 1, box: HILLS, limit, gaps: "stop" });
      for (const part of shapes(drawn.over)) {
        const xs = part.map(([x]) => x);
        const [from, to] = [Math.min(...xs), Math.max(...xs)];
        for (let x = Math.max(0, from + 0.3); x < Math.min(HILLS.w, to - 0.3); x += step / 4) {
          assert.ok(known(x), `solid at ${x}`);
        }
      }
      // Each reading is on a line or is a dot; the dots are the readings alone.
      const alone = values.flatMap((value, index) =>
        value !== null &&
        (values[index - 1] ?? null) === null &&
        (values[index + 1] ?? null) === null
          ? [value]
          : [],
      );
      assert.equal(drawn.dots.length, alone.length);
      drawn.dots.forEach(({ y, over }, index) => {
        const value = alone[index] ?? 0;
        assert.ok(near(y, HILLS.base - value * (HILLS.base - HILLS.top)));
        assert.equal(over, side === "above" ? value > 0.7 : value < 0.7);
      });
      drawn.readings.forEach((reading, index) => {
        if (!reading || (alone.length > 0 && drawn.dots.some(({ x }) => x === reading.x))) return;
        const off = Math.min(...shapes(drawn.line).map((line) => distance(line, reading)));
        assert.ok(off <= 1.6, `reading ${index} is on a line`);
      });
    }
  });
});

test("hills that stop at a gap are one range: a thin straight line and the ground go over it", () => {
  each((random) => {
    const count = 3 + Math.floor(random() * 80);
    const values = Array.from({ length: count }, () => (random() < 0.5 ? null : random()));
    const { readings, bridges, shade } = hills({ values, max: 1, box: HILLS, gaps: "stop" });
    const known = readings.flatMap((reading, index) => (reading ? [{ ...reading, index }] : []));
    const gaps = known.flatMap((from, at) => {
      const to = known[at + 1];
      return to && to.index - from.index > 1 ? [{ from, to }] : [];
    });
    const drawn = shapes(bridges);
    assert.equal(drawn.length, gaps.length);
    drawn.forEach((bridge, at) => {
      const { from, to } = gaps[at] as (typeof gaps)[number];
      const xs = bridge.map(([x]) => x);
      assert.ok(Math.min(...xs) >= from.x - 1 && Math.max(...xs) <= to.x + 1);
      for (const [x, y] of bridge) {
        const straight = from.y + ((to.y - from.y) * (x - from.x)) / (to.x - from.x);
        // Half of its width, measured across the line.
        const across = Math.abs(y - straight) * Math.cos(Math.atan2(to.y - from.y, to.x - from.x));
        assert.ok(across <= 0.55, `${across} from the straight line`);
      }
    });
    // Readings of one height, so the straight line is known: the ground has no sign of the gaps.
    const level = 0.2 + random() * 0.8;
    const flat = values.map((value, index) =>
      value === null && index > 0 && index < count - 1 ? null : level,
    );
    const box = { max: 1, box: HILLS, gaps: "stop" } as const;
    const [some, all] = [
      hills({ values: flat, ...box }),
      hills({ values: flat.map(() => level), ...box }),
    ];
    assert.deepEqual([some.shade, some.shine], [all.shade, all.shine]);
    assert.equal(all.bridges, "");
  });
});

test("a ring has one mark for each case, all in its box, and discs that never touch the count", () => {
  each((random) => {
    const states: RingCase[] = ["pass", "fixed", "fail"];
    const cases = Array.from(
      { length: 1 + Math.floor(random() * 70) },
      () => states[Math.floor(random() * 3)] ?? "pass",
    );
    const box = { w: 431, h: 140, cx: 215, cy: 70, outer: 62 };
    const { marks, disc, inner } = ring({ cases, box });
    assert.deepEqual(
      marks.map(({ state }) => state),
      cases,
    );
    assert.equal(disc === null, cases.length > 40);
    for (const { x, y } of marks) {
      const far = Math.hypot(x - box.cx, y - box.cy) + (disc ?? 0);
      assert.ok(far <= box.outer + 0.1);
      assert.ok(Math.hypot(x - box.cx, y - box.cy) - (disc ?? 0) > inner);
    }
    assert.ok(inner > 30);
  });
});

test("a ring of a large test has a share of the marks for each state, and each state has one", () => {
  each((random) => {
    const most = 120;
    const states: RingCase[] = ["fixed", "pass", "fail"];
    const sizes = states.map(() => Math.floor(random() ** 3 * 2_000));
    const cases = states.flatMap((state, index) =>
      Array.from({ length: sizes[index] ?? 0 }, () => state),
    );
    const { marks } = ring({ cases, box: { w: 431, h: 140, cx: 215, cy: 70, outer: 62 } });
    assert.equal(marks.length, Math.min(most, cases.length));
    states.forEach((state, index) => {
      const drawn = marks.filter((mark) => mark.state === state).length;
      const size = sizes[index] ?? 0;
      assert.equal(drawn > 0, size > 0);
      const share = (size / Math.max(1, cases.length)) * marks.length;
      assert.ok(Math.abs(drawn - share) <= 2, `${state}: ${drawn} for ${share}`);
    });
  });
});

test("a tunnel puts each step at its offset, as long as its time, one level under the last", () => {
  each((random) => {
    const steps = Array.from({ length: 1 + Math.floor(random() * 6) }, () => {
      const from = random() * 0.9;
      return { from, to: from + random() * (1 - from), marked: random() > 0.7 };
    });
    const box = { w: 431, top: 4, floor: 136, left: 28, right: 28 };
    const { rooms, shafts } = tunnel({ steps, box });
    assert.equal(rooms.length, steps.length);
    assert.equal(shafts.length, steps.length);
    rooms.forEach((room, index) => {
      const step = steps[index] as (typeof steps)[number];
      assert.ok(near(room.x, 28 + step.from * 375));
      assert.ok(near(room.to - room.x, Math.max(3, (step.to - step.from) * 375)));
      assert.ok(room.y > (rooms[index - 1]?.y ?? box.top) && room.y < box.floor);
    });
  });
});

test("a stem has the middle of its disc at the time of its run, and the discs never touch", () => {
  each((random) => {
    const runs = Array.from({ length: 1 + Math.floor(random() * 40) }, () => ({
      durationMs: random() * 9_000,
      failed: random() > 0.6,
    }));
    const box = { w: 431, top: 4, base: 116, left: 28, right: 28 };
    const drawn = stems({ runs, box });
    const longest = Math.max(1, ...runs.map((run) => run.durationMs));
    assert.deepEqual(
      drawn.stems.map(({ failed }) => failed),
      runs.map(({ failed }) => failed),
    );
    drawn.stems.forEach(({ x, y }, index) => {
      const share = (runs[index]?.durationMs ?? 0) / longest;
      assert.ok(near(y, 116 - share * (112 - drawn.disc)));
      assert.ok(y - drawn.disc >= box.top - 0.1);
      const before = drawn.stems[index - 1];
      if (before) assert.ok(x - before.x > drawn.disc * 2);
    });
  });
});

test("the path text of each picture is at most 25 KB, on a phone and on a wide card", () => {
  each((random) => {
    for (const w of [340, 431, 576, 860]) {
      const values = Array.from({ length: 168 }, () => random() * 90);
      const drawn = hills({
        values,
        max: 90,
        box: { ...HILLS, w },
        limit: { value: 40, side: "above" },
      });
      const count = (texts: string[]) => texts.join("").length;
      const sizes = {
        hills: count([drawn.line, drawn.over, drawn.shade, drawn.shine]),
        plain: count([plain({ ...HILLS, w })]),
        ring: (() => {
          const box = { w, h: 140, cx: w / 2, cy: 70, outer: 62 };
          const sizeOf = (length: number) => {
            const cases = Array.from({ length }, (): RingCase => "pass");
            const { waves, collar, hatch, tick, marks } = ring({ cases, box });
            return count([waves, collar, hatch, ...marks.map(() => tick)]);
          };
          return Math.max(sizeOf(20), sizeOf(2_000));
        })(),
        tunnel: count([
          tunnel({
            steps: Array.from({ length: 6 }, (_, i) => ({
              from: i / 6,
              to: (i + 1) / 6,
              marked: false,
            })),
            box: { w, top: 4, floor: 136, left: 28, right: 28 },
          }).ground,
        ]),
      };
      for (const [name, size] of Object.entries(sizes)) {
        assert.ok(size > 0 && size <= MOST, `${name} at ${w}: ${size}`);
      }
    }
  }, 4);
});

/** The same cases on each run: a small seeded generator. */
function each(check: (random: () => number) => void, times = 60): void {
  for (let seed = 1; seed <= times; seed++) {
    let state = seed * 2_654_435_761;
    check(() => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    });
  }
}

/** The corners of each closed shape of a path. */
function shapes(path: string): [number, number][][] {
  return path
    .split("M")
    .slice(1)
    .map((part) => {
      const numbers = (part.match(/-?\d*\.?\d+/g) ?? []).map(Number);
      let [x, y] = [0, 0];
      const corners: [number, number][] = [];
      for (let i = 0; i < numbers.length; i += 2) {
        x += numbers[i] ?? 0;
        y += numbers[i + 1] ?? 0;
        corners.push([x, y]);
      }
      return corners;
    });
}

function distance(shape: readonly [number, number][], { x, y }: { x: number; y: number }): number {
  let best = Number.POSITIVE_INFINITY;
  shape.forEach(([ax, ay], index) => {
    const [bx, by] = shape[(index + 1) % shape.length] as [number, number];
    const long = (bx - ax) ** 2 + (by - ay) ** 2 || 1;
    const t = Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / long));
    best = Math.min(best, Math.hypot(x - ax - t * (bx - ax), y - ay - t * (by - ay)));
  });
  return best;
}
