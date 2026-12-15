import assert from "node:assert/strict";
import { test } from "node:test";
import { stepChoreography, stepWay } from "./step-motion";

test("a step is no move when nothing was shown before or the same step is read again", () => {
  assert.equal(stepWay(null, { id: "github", index: 2 }), null);
  assert.equal(stepWay({ id: "github", index: 2 }, { id: "github", index: 2 }), null);
});

test("a later step moves forward and an earlier one moves back", () => {
  assert.equal(stepWay({ id: "github", index: 2 }, { id: "slack", index: 3 }), "forward");
  assert.equal(stepWay({ id: "alert", index: 6 }, { id: "scorer", index: 5 }), "back");
});

test("another step at the same place moves forward", () => {
  assert.equal(stepWay({ id: "name", index: 1 }, { id: "github", index: 1 }), "forward");
});

test("forward: the new step comes in from the right, the old one leaves to the left", () => {
  const motion = stepChoreography("forward", { reducedMotion: false, shift: 12, from: 1 });
  assert.deepEqual(motion.incoming.keyframes, [
    { opacity: 0, transform: "translateX(12px)" },
    { opacity: 1, transform: "translateX(0px)" },
  ]);
  assert.deepEqual(motion.outgoing.keyframes, [
    { opacity: 1, transform: "translateX(0px)" },
    { opacity: 0, transform: "translateX(-12px)" },
  ]);
});

test("back mirrors forward", () => {
  const motion = stepChoreography("back", { reducedMotion: false, shift: 12, from: 1 });
  assert.equal(motion.incoming.keyframes[0]?.transform, "translateX(-12px)");
  assert.equal(motion.outgoing.keyframes.at(-1)?.transform, "translateX(12px)");
});

test("the old step leaves from the opacity it had, so an interrupted change does not flash", () => {
  const motion = stepChoreography("forward", { reducedMotion: false, shift: 12, from: 0.4 });
  assert.equal(motion.outgoing.keyframes[0]?.opacity, 0.4);
});

test("the two steps overlap: the new one starts before the old one is gone", () => {
  const motion = stepChoreography("forward", { reducedMotion: false, shift: 12, from: 1 });
  assert.ok(motion.incoming.delay < motion.outgoing.duration);
  assert.ok(motion.incoming.delay + motion.incoming.duration > motion.outgoing.duration);
});

test("reduced motion: a cross-fade only, nothing moves", () => {
  for (const way of ["forward", "back"] as const) {
    const motion = stepChoreography(way, { reducedMotion: true, shift: 12, from: 1 });
    for (const frame of [...motion.incoming.keyframes, ...motion.outgoing.keyframes]) {
      assert.equal(frame.transform, undefined);
    }
    assert.equal(motion.incoming.keyframes[0]?.opacity, 0);
    assert.equal(motion.outgoing.keyframes.at(-1)?.opacity, 0);
  }
});

test("no shift (a phone): a cross-fade with no sideways move", () => {
  const motion = stepChoreography("forward", { reducedMotion: false, shift: 0, from: 1 });
  assert.equal(motion.incoming.keyframes[0]?.transform, "translateX(0px)");
  assert.equal(motion.outgoing.keyframes.at(-1)?.transform, "translateX(0px)");
});
