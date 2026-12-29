import assert from "node:assert/strict";
import { test } from "node:test";
import { SETUP_COMPLETE } from "@/lib/console/onboarding/plan/marks";
import { type SkipDeps, skipOnboardingSteps } from "./skip";

function store(port?: SkipDeps["port"]) {
  const writes: unknown[] = [];
  const deps: SkipDeps = {
    setSkipped: async (projectId, steps, skipped) => {
      writes.push([projectId, ...steps, skipped]);
    },
    ...(port ? { port } : {}),
  };
  return { writes, deps };
}

test("steps are skipped together, or brought back", async () => {
  const s = store();
  assert.deepEqual(await skipOnboardingSteps("p-1", ["alert", "scorer"], true, s.deps), {
    ok: true,
  });
  assert.deepEqual(await skipOnboardingSteps("p-1", ["slack"], false, s.deps), { ok: true });
  assert.deepEqual(await skipOnboardingSteps("p-1", ["alert"], false, s.deps), { ok: true });
  assert.deepEqual(s.writes, [
    ["p-1", "alert", "scorer", true],
    ["p-1", "slack", false],
    // Its card is in the count: a setup that was complete opens again.
    ["p-1", "alert", SETUP_COMPLETE, false],
  ]);
});

test("the name step and an unknown step are refused, and nothing is written", async () => {
  const s = store();
  for (const steps of [["name"], ["nope"], ["slack", "nope"], []]) {
    assert.equal((await skipOnboardingSteps("p-1", steps, true, s.deps)).ok, false);
  }
  assert.deepEqual(s.writes, []);
});

test("a step that the edition's plan adds is skipped as the core's are", async () => {
  const s = store({
    plan: ({ before, cards }) => ({ before, cards: [...cards, { id: "ours", places: ["cards"] }] }),
    steps: { ours: { read: async () => ({ state: "hidden" }) } },
  });
  assert.deepEqual(await skipOnboardingSteps("p-1", ["ours"], true, s.deps), { ok: true });
});
