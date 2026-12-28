import assert from "node:assert/strict";
import { test } from "node:test";
import { skipOnboardingStep } from "./skip";

function store() {
  const writes: unknown[] = [];
  return {
    writes,
    deps: {
      setSkipped: async (projectId: string, step: string, skipped: boolean) => {
        writes.push([projectId, step, skipped]);
      },
    },
  };
}

test("a step is skipped, or brought back", async () => {
  const s = store();
  assert.deepEqual(await skipOnboardingStep("p-1", "slack", true, s.deps), { ok: true });
  assert.deepEqual(await skipOnboardingStep("p-1", "slack", false, s.deps), { ok: true });
  assert.deepEqual(s.writes, [
    ["p-1", "slack", true],
    ["p-1", "slack", false],
  ]);
});

test("the name step and an unknown step are refused, and nothing is written", async () => {
  const s = store();
  const name = await skipOnboardingStep("p-1", "name", true, s.deps);
  assert.equal(name.ok, false);
  const unknown = await skipOnboardingStep("p-1", "nope", true, s.deps);
  assert.equal(unknown.ok, false);
  assert.deepEqual(s.writes, []);
});

test("several steps are skipped in one call, and one refused step writes none of them", async () => {
  const s = store();
  assert.deepEqual(await skipOnboardingStep("p-1", ["slack", "github"], true, s.deps), {
    ok: true,
  });
  assert.deepEqual(s.writes, [
    ["p-1", "slack", true],
    ["p-1", "github", true],
  ]);

  const mixed = await skipOnboardingStep("p-1", ["evals", "name"], true, s.deps);
  assert.equal(mixed.ok, false);
  assert.equal((await skipOnboardingStep("p-1", [], true, s.deps)).ok, false);
  assert.equal(s.writes.length, 2);
});
