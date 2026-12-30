import assert from "node:assert/strict";
import { test } from "node:test";
import { promptBlocked, waitingRuns } from "./home-model";
import type { CaseResult } from "./types";

type Result = Parameters<typeof waitingRuns>[0][number];

const cases = (letters: string): CaseResult[] =>
  [...letters].map((letter, at) => ({
    caseId: String(at),
    result: letter === "p" ? "pass" : "fail",
  }));

/** A run that proved a gain: 8 cases better and none worse. */
function result(
  id: string,
  over: { run?: object; kind?: "prompt" | "playbook"; ship?: object; after?: string } = {},
): Result {
  const after = cases(over.after ?? "pppppppppp");
  return {
    run: { id, promptId: "prompt-1", outcomeCode: null, ...over.run },
    candidate: { id: `c-${id}`, kind: over.kind ?? "prompt" },
    arms: [
      { arm: "baseline", passRate: 0.2, caseResults: cases("ffffffffpp") },
      { arm: over.kind ?? "prompt", passRate: 1, caseResults: after },
    ],
    ship: { state: "ready", shipment: null, history: [], changed: null, ...over.ship },
  } as unknown as Result;
}
const waiting = (...results: Result[]) => [...waitingRuns(results)];
const shipment = { version: 5 };

test("the newest proven result of each part waits for a person", () => {
  assert.deepEqual(waiting(result("b", { kind: "playbook" }), result("a"), result("old")), [
    ["playbook", "b"],
    ["prompt", "a"],
  ]);
});

test("a shipped, stale, unproven or unreliable result waits for nobody", () => {
  assert.deepEqual(waiting(result("live", { ship: { state: "live", shipment } })), []);
  assert.deepEqual(
    waiting(result("stale", { ship: { state: "closed", changed: "playbook" } })),
    [],
  );
  assert.deepEqual(waiting(result("unproven", { after: "ppfffffffpp" })), []);
  assert.deepEqual(waiting(result("bad", { run: { outcomeCode: "unreliable" } })), []);
  // With a newer playbook that went live, the older one is history, also after it was withdrawn.
  const kind = "playbook" as const;
  for (const state of ["live", "ended"]) {
    const newer = result("new", { kind, ship: { state, shipment } });
    assert.deepEqual(waiting(newer, result("old", { kind })), []);
  }
});

test("a proven prompt that is not in the Catalog waits, because a person can copy it", () => {
  const traces = { run: { promptId: null }, ship: { state: "closed" } };
  assert.deepEqual(waiting(result("new", traces), result("old", traces)), [["prompt", "new"]]);
  const stale = { ...traces, ship: { state: "closed", changed: "playbook" } };
  assert.deepEqual(waiting(result("stale", stale)), []);
  // One that a person copied and that went live waits no more.
  const copied = { ...traces, ship: { state: "live", history: [{ how: "seen" }] } };
  assert.deepEqual(waiting(result("copied", copied), result("old", traces)), []);
});

test("the prompt is blocked only while the newest run that looked for it found none", () => {
  const looked = (over: object) => [
    {
      promptId: null,
      evaluator: null,
      outcomeCode: null,
      baseText: "",
      promptRecorded: null,
      ...over,
    } as Parameters<typeof promptBlocked>[1][number],
  ];
  const missing = looked({ outcomeCode: "no_recorded_prompt" });
  assert.match(promptBlocked(false, missing) ?? "", /do not show the prompt\. You can train/);
  assert.match(
    promptBlocked(false, looked({ outcomeCode: "no_shared_prompt" })) ?? "",
    /different prompts/,
  );
  assert.equal(promptBlocked(true, missing), null, "the Catalog has one now");
  assert.equal(promptBlocked(false, []), null, "no run looked");
  const found = looked({ evaluator: "stand-in", baseText: "You are.", promptRecorded: true });
  assert.equal(promptBlocked(false, [...found, ...missing]), null);
});
