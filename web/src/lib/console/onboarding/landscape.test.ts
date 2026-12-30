import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { landSize, landscapeOf } from "@/lib/console/onboarding/landscape";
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
