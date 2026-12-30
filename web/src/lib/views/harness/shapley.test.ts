import assert from "node:assert/strict";
import { test } from "node:test";
import { isProven, type MeasuredVersion, pointsOf, shapleyOf } from "./shapley";
import type { CaseResult } from "./types";

/** One letter for each case: p pass, f fail, x invalid. */
const results = (text: string): CaseResult[] =>
  [...text].map((letter, index) => ({
    caseId: `case-${String(index).padStart(2, "0")}`,
    result: letter === "p" ? "pass" : letter === "f" ? "fail" : "invalid",
  }));
const version = <P extends string>(parts: P[], text: string): MeasuredVersion<P> => ({
  parts,
  results: results(text),
});
const near = (actual: number | undefined, expected: number) =>
  assert.ok(
    actual !== undefined && Math.abs(actual - expected) < 1e-12,
    `${actual} is not ${expected}`,
  );

const TWO = ["prompt", "playbook"] as const;
const two = (none: string, prompt: string, playbook: string, both: string) =>
  shapleyOf(
    TWO,
    [
      version<(typeof TWO)[number]>([], none),
      version(["prompt"], prompt),
      version(["playbook"], playbook),
      version(["prompt", "playbook"], both),
    ],
    "seed",
  );

test("two parts: the shares are the known values and add up to the gain", () => {
  // The rates: 20%, 60%, 50% and 80%. Prompt: (40 + 30) / 2. Playbook: (30 + 20) / 2.
  const found = two("ppffffffff", "ppppppffff", "pppppfffff", "ppppppppff");
  assert.ok(found);
  assert.equal(found.cases, 10);
  near(found.before, 0.2);
  near(found.after, 0.8);
  const [prompt, playbook] = found.shares;
  near(prompt?.change, 0.35);
  near(playbook?.change, 0.25);
  near((prompt?.change ?? 0) + (playbook?.change ?? 0), found.gain.change);
  // With the other part in place.
  assert.deepEqual(
    found.onTop.map(({ part, better, worse }) => ({ part, better, worse })),
    [
      { part: "prompt", better: 3, worse: 0 },
      { part: "playbook", better: 2, worse: 0 },
    ],
  );
  near(found.onTop[0]?.change, 0.3);
  near(found.onTop[1]?.change, 0.2);
});

test("three parts: the shares are the known values and add up to the gain", () => {
  const [A, B, C] = ["a", "b", "c"] as const;
  type Part = typeof A | typeof B | typeof C;
  // Six cases. a alone passes 1 case, b alone 2, c alone 0, a+b 4, a+c 1, b+c 2, all 6.
  const found = shapleyOf<Part>(
    [A, B, C],
    [
      version<Part>([], "ffffff"),
      version<Part>([A], "pfffff"),
      version<Part>([B], "ppffff"),
      version<Part>([C], "ffffff"),
      version<Part>([A, B], "ppppff"),
      version<Part>([A, C], "pfffff"),
      version<Part>([C, B], "ppffff"),
      version<Part>([C, B, A], "pppppp"),
    ],
    "seed",
  );
  assert.ok(found);
  // By hand, in cases: a = (2·1 + (4−2) + (1−0) + 2·(6−2)) / 6 = 13/6, b = 19/6, c = 4/6.
  const shares = found.shares.map(({ change }) => change * 6);
  near(shares[0], 13 / 6);
  near(shares[1], 19 / 6);
  near(shares[2], 4 / 6);
  near(
    found.shares.reduce((total, { change }) => total + change, 0),
    found.gain.change,
  );
  near(found.gain.change, 1);
});

test("a part that changes no case has the share 0, and the test cannot tell it", () => {
  const found = two("ppffffffff", "pppppppppp", "ppffffffff", "pppppppppp");
  const playbook = found?.shares[1];
  assert.deepEqual(playbook, { part: "playbook", change: 0, low: 0, high: 0 });
  assert.equal(isProven(playbook), false);
  assert.ok(found?.shares[0] && isProven(found.shares[0]));
  assert.deepEqual(pointsOf([0.8, 0], { before: 0.2, after: 1 }), [80, 0]);
});

test("a harmful part has a negative share", () => {
  const found = two("ppppppffff", "pppppppppp", "ppffffffff", "ppppppffff");
  near(found?.gain.change, 0);
  near(found?.shares[0]?.change, 0.4);
  near(found?.shares[1]?.change, -0.4);
  assert.ok((found?.shares[1]?.high ?? 0) < 0);
});

test("only the cases with a valid result in all versions count", () => {
  const found = two("ffffx", "pfpxp", "ffffp", "ppppp");
  assert.equal(found?.cases, 3);
  near(found?.before, 0);
  near(found?.after, 1);
  assert.equal(two("xx", "pp", "pp", "pp"), null);
});

test("a missing version gives no shares, and the same results give the same interval", () => {
  assert.equal(shapleyOf(TWO, [version([], "pf")], "seed"), null);
  const once = () => two("ppffffffff", "ppppppffff", "pppppfffff", "ppppppppff");
  assert.deepEqual(once(), once());
});

test("the shown points add up to the difference of the shown rates", () => {
  // 46.6% to 76.4% is shown as 47% to 76%.
  for (const [shares, rates] of [
    [[0.149, 0.149], { before: 0.466, after: 0.764 }],
    [[0.302, 0], { before: 0.464, after: 0.766 }],
    [[0.35, -0.055], { before: 0.2, after: 0.495 }],
  ] as const) {
    const points = pointsOf(shares, rates);
    const shown = Math.round(rates.after * 100) - Math.round(rates.before * 100);
    assert.equal(
      points.reduce((total, one) => total + one, 0),
      shown,
    );
    points.forEach((one, index) => {
      assert.ok(Math.abs(one - (shares[index] ?? 0) * 100) <= 1.5, `${one}`);
    });
  }
});
