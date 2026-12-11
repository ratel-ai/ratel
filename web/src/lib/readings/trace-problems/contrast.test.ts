import assert from "node:assert/strict";
import { test } from "node:test";
import { seeded } from "./bench/builder";
import { type ContrastUnit, contrast, RUN_DRIVER_KINDS, ruledOut } from "./contrast";

/**
 * The search for a cause: what the units with the issue have in common,
 * several times as often as the others, in both halves of the window.
 */

const HOUR = 3_600_000;

function units(
  n: number,
  shape: (k: number, random: () => number) => Partial<ContrastUnit> & { hit: boolean },
  seed = 1,
): ContrastUnit[] {
  const random = seeded(seed);
  return Array.from({ length: n }, (_, k) => ({
    at: k * HOUR,
    calls: 3,
    tools: new Map([["read", 1]]),
    ...shape(k, random),
  }));
}

test("a release that carries the failures is named, with both sides counted", () => {
  const result = contrast(
    units(400, (k, random) => {
      const release = k % 3 === 0 ? "v2" : "v1";
      return { release, hit: random() < (release === "v2" ? 0.4 : 0.02) };
    }),
  );
  assert.equal(result.cause?.kind, "release");
  assert.equal(result.cause?.value, "v2");
  assert.ok(result.cause!.with.hit > 0 && result.cause!.with.runs === 134);
  assert.equal(result.cause!.without.runs, 266);
  // v1 was tested and dropped: too few of its runs fail to say anything.
  const v1 = result.tested.find((entry) => entry.kind === "release" && entry.value === "v1");
  assert.equal(v1?.dropped, "too_few");
});

test("a candidate seen in one half of the window only is not the cause", () => {
  const result = contrast(
    units(400, (k) => {
      const late = k >= 200;
      // The segment fails only late; early on it is as good as the rest.
      const segment = k % 2 ? "agent-b" : "agent-a";
      return { segment, hit: late ? segment === "agent-b" && k % 4 === 1 : k % 20 === 0 };
    }),
  );
  assert.equal(result.cause, null);
  const b = result.tested.find((entry) => entry.value === "agent-b");
  assert.equal(b?.dropped, "one_half");
});

test("a candidate behind too few of the issue's units is narrow, and too few units is too few", () => {
  const result = contrast(
    units(1_000, (k) => {
      const model = k < 30 ? "rare-model" : "main-model";
      // The rare model always fails, but most failures are elsewhere.
      return { model, hit: model === "rare-model" || k % 5 === 0 };
    }),
  );
  const rare = result.tested.find((entry) => entry.value === "rare-model");
  assert.equal(rare?.dropped, "narrow");
  const few = contrast(units(30, (k) => ({ model: k < 5 ? "x" : "y", hit: k < 5 })));
  assert.equal(few.tested.find((entry) => entry.value === "x")?.dropped, "too_few");
});

test("a narrower candidate is named only when it explains more: the number of calls wins a tie", () => {
  // Every run of 6 calls or more uses `fetch`, and only they fail: the calls explain it as well as the tool.
  const tied = contrast(
    units(300, (k) => {
      const long = k % 3 === 0;
      return {
        calls: long ? 8 : 2,
        tools: new Map(long ? [["fetch", 4]] : [["read", 2]]),
        hit: long && k % 2 === 0,
      };
    }),
    { kinds: RUN_DRIVER_KINDS, minZ: 0 },
  );
  assert.equal(tied.cause?.kind, "calls");
  // With the tool also in short runs that do not fail, and long runs without it failing less, the tool is named.
  const tool = contrast(
    units(300, (k) => {
      const uses = k % 3 === 0;
      return {
        calls: k % 2 ? 8 : 2,
        tools: new Map(uses ? [["fetch", 1]] : [["read", 2]]),
        hit: uses && k % 6 !== 3,
      };
    }),
  );
  assert.equal(tool.cause?.kind, "tool");
  assert.equal(tool.cause?.toolId, "fetch");
});

test("what was ruled out: at most five, one a candidate, the closest first", () => {
  const result = contrast(
    units(400, (k, random) => {
      const release = k % 3 === 0 ? "v2" : "v1";
      return {
        release,
        segment: k % 2 ? "a" : "b",
        model: k % 5 ? "m1" : "m2",
        before: k % 7 ? "read" : "list",
        input: 100 + (k % 50),
        hit: random() < (release === "v2" ? 0.4 : 0.02),
      };
    }),
  );
  const out = ruledOut(result);
  assert.ok(out.length > 0 && out.length <= 5);
  assert.ok(out.every((entry) => entry.dropped !== null));
  for (let i = 1; i < out.length; i += 1) assert.ok(out[i - 1]!.coverage >= out[i]!.coverage);
  const keys = out.map((entry) => `${entry.kind}|${entry.toolId}|${entry.value}`);
  assert.equal(new Set(keys).size, keys.length);
});

test("issues spread at random name a cause in few windows", () => {
  let named = 0;
  const windows = 300;
  for (let seed = 1; seed <= windows; seed += 1) {
    const result = contrast(
      units(
        300,
        (k, random) => ({
          calls: 1 + Math.floor(random() * 10),
          tools: new Map([[["read", "list", "fetch"][Math.floor(random() * 3)]!, 1]]),
          segment: random() < 0.5 ? "a" : "b",
          model: random() < 0.3 ? "m2" : "m1",
          release: random() < 0.4 ? "v2" : "v1",
          before: random() < 0.5 ? "read" : "list",
          input: Math.floor(random() * 5_000),
          hit: random() < 0.15,
        }),
        seed,
      ),
    );
    if (result.cause) named += 1;
  }
  assert.ok(named / windows <= 0.02, `${named} of ${windows} random windows named a cause`);
});

test("time spent in tool calls is named when the units over it have the issue far more often, and only when it explains more", () => {
  // A quarter of the units spend 30 s or more in tool calls; three in four of those have the issue.
  const timed = units(600, (_k, random) => {
    const long = random() < 0.25;
    return {
      toolMs: long ? 30_000 + Math.floor(random() * 9_000) : 1_000 + Math.floor(random() * 1_500),
      hit: random() < (long ? 0.75 : 0.01),
    };
  });
  const result = contrast(timed, { kinds: [...RUN_DRIVER_KINDS, "tool_time"] });
  assert.equal(result.cause?.kind, "tool_time");
  // A whole number of seconds, among the times of the units with the issue.
  assert.ok(result.cause!.calls! >= 30_000 && result.cause!.calls! % 1_000 === 0);
  assert.ok(result.cause!.without.runs >= 400);
  // The same units, where the long ones are also the ones with many calls: the number of calls wins the tie.
  const tied = timed.map((unit) => ({ ...unit, calls: (unit.toolMs ?? 0) >= 30_000 ? 8 : 2 }));
  assert.equal(contrast(tied, { kinds: [...RUN_DRIVER_KINDS, "tool_time"] }).cause?.kind, "calls");
  // Units that carry no time are never on the side with the cause, and under a second nothing is tested.
  const untimed = contrast(
    timed.map(({ toolMs: _ms, ...unit }) => unit),
    { kinds: ["tool_time"] },
  );
  assert.deepEqual(untimed, { cause: null, tested: [] });
  const short = contrast(
    timed.map((unit) => ({ ...unit, toolMs: 400 })),
    { kinds: ["tool_time"] },
  );
  assert.deepEqual(short.tested, []);
});

test("issues spread at random name time as a cause in few windows", () => {
  let named = 0;
  const windows = 300;
  for (let seed = 1; seed <= windows; seed += 1) {
    const result = contrast(
      units(
        300,
        (_k, random) => ({
          calls: 1 + Math.floor(random() * 10),
          tools: new Map([[["read", "list", "fetch"][Math.floor(random() * 3)]!, 1]]),
          toolMs: Math.floor(random() * 60_000),
          hit: random() < 0.15,
        }),
        seed,
      ),
      { kinds: [...RUN_DRIVER_KINDS, "tool_time"] },
    );
    if (result.cause) named += 1;
  }
  assert.ok(named / windows <= 0.02, `${named} of ${windows} random windows named a cause`);
});

test("units that share one time are split in two halves by rank, so the cause still shows in both", () => {
  // A batch import: every unit carries the same time.
  const result = contrast(
    units(400, (k, random) => {
      const release = k % 3 === 0 ? "v2" : "v1";
      return { at: 0, release, hit: random() < (release === "v2" ? 0.4 : 0.02) };
    }),
  );
  assert.equal(result.cause?.kind, "release");
  assert.equal(result.cause?.value, "v2");
});
