import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import {
  ask,
  came,
  type Layer,
  landSize,
  landscapeOf,
  shown,
} from "@/lib/console/onboarding/landscape";
import type { OnboardingPose } from "@/lib/contracts/onboarding-plan";

const POSES: Record<OnboardingPose, true> = {
  waving: true,
  searching: true,
  tangled: true,
  celebration: true,
  construction: true,
  sleeping: true,
};

test("each pose has its landscape for the night and for the day, in both formats", () => {
  for (const pose of [...(Object.keys(POSES) as OnboardingPose[]), null]) {
    for (const mood of ["night", "sunrise"] as const) {
      for (const format of ["avif", "webp"]) {
        const file = `public/landscapes/${landscapeOf(pose, mood)}.${format}`;
        assert.ok(existsSync(file), file);
      }
    }
  }
});

test("the landscape is full until the words need the room of the badger, then it gets smaller", () => {
  assert.equal(landSize(408, 340), 1);
  assert.equal(landSize(408, 323), 1);
  assert.ok(landSize(408, 260) < 0.85);
  assert.ok(landSize(408, 260) > landSize(408, 220));
  // Never so small that its lines run together.
  assert.equal(landSize(408, 40), landSize(408, 0));
});

test("the last picture stays until the next one is there, and a late one never comes back", () => {
  const see = (layers: readonly Layer[]) =>
    layers.filter((layer) => shown(layers, layer)).map(({ name }) => name);
  const night = came(ask([], "night"), "night");
  assert.deepEqual(see(night), ["night"]);
  const asked = ask(night, "day");
  assert.deepEqual(see(asked), ["night"]);
  const day = came(asked, "day");
  assert.deepEqual(see(day), ["day"]);
  // The night picture is still there, on its way out.
  assert.deepEqual(
    day.map(({ name }) => name),
    ["night", "day"],
  );

  // The night picture is slower than the day one: it is gone before it comes.
  const late = came(ask(ask([], "night"), "day"), "day");
  assert.deepEqual(late, [{ name: "day", came: true }]);
  assert.equal(came(late, "night"), late);
  // It comes while the day one is still on its way: it shows until then.
  const between = came(ask(ask([], "night"), "day"), "night");
  assert.deepEqual(see(between), ["night"]);
  assert.deepEqual(see(came(between, "day")), ["day"]);
});
