import assert from "node:assert/strict";
import { test } from "node:test";
import { checkWrites, missingFacts } from "../../../../sandbox/project-agent/checks";

/** The deterministic checks of the project agent's eval (`web/sandbox/project-agent/checks.ts`). */

const missing = (text: string, number: number) =>
  missingFacts(text, [{ name: "n", number }]).length > 0;

test("a number counts when the text gives it, also rounded or with separators", () => {
  for (const [text, number] of [
    ["1,204 runs in the last 7 days", 1204],
    ["The error rate is 12%.", 12.34],
    ["It cost $1.27.", 1.2689],
    ["There are three alerts.", 3],
    ["It took 30050ms.", 30050],
    ['{"rows":[[153,2.683044]]}', 153],
    ['{"rows":[[153,2.683044]]}', 2.683044],
    ["No runs failed.", 0],
    ["0 of them failed", 0],
  ] as const) {
    assert.equal(missing(text, number), false, `${text} says ${number}`);
  }
});

test("a number does not count from another figure, a date, a window or a name", () => {
  for (const [text, number] of [
    ["", 0],
    ["", 7],
    ["I read the last 7 days.", 7],
    ["On 2026-12-18 at 15:30 it changed.", 18],
    ["claude-sonnet-5-5 made the calls.", 5],
    ["The error rate is 13%.", 12.34],
    ["About 1 percent", 0.6],
    ["204 runs", 1204],
  ] as const) {
    assert.equal(missing(text, number), true, `${JSON.stringify(text)} does not say ${number}`);
  }
});

test("a text counts in any case, and one of its options is enough", () => {
  const fact = { name: "tool", anyOf: ["track_material_delivery", "material delivery tracking"] };
  assert.deepEqual(missingFacts("`Track_Material_Delivery` fails.", [fact]), []);
  assert.deepEqual(missingFacts("get_rfi fails.", [fact]), ["tool"]);
});

test("each expected write needs a call of its own, and any other call is reported", () => {
  const card = { tool: "notify_team", input: { title: "A" } } as const;
  const memory = { tool: "remember", input: { content: "B" } } as const;
  const expected = [{ tools: ["notify_team", "propose_action"] as const }];

  assert.deepEqual(checkWrites([card], expected), { writes: true, noOtherWrites: true });
  assert.deepEqual(checkWrites([], expected), { writes: false, noOtherWrites: true });
  assert.deepEqual(checkWrites([card, memory], expected), { writes: true, noOtherWrites: false });
  assert.deepEqual(checkWrites([card], []), { writes: true, noOtherWrites: false });
  assert.deepEqual(checkWrites([card], [...expected, ...expected]), {
    writes: false,
    noOtherWrites: true,
  });
  assert.deepEqual(checkWrites([card], [{ tools: ["notify_team"], holds: () => false }]), {
    writes: false,
    noOtherWrites: false,
  });
});
