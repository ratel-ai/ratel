import assert from "node:assert/strict";
import { test } from "node:test";
import { cardFace, operationLabel } from "./card-buttons";
import type { NeedsYouCard } from "./needs-you";

type Shape = Pick<NeedsYouCard, "kind" | "status" | "outcome" | "actions" | "resolution">;

const RESOLUTION = {
  by: "user-2",
  name: "Ada",
  via: "slack" as const,
  at: "2026-11-30T10:00:00.000Z",
};

const card = (shape: Partial<Shape>): Shape => ({
  kind: "proposal",
  status: "open",
  outcome: null,
  actions: [],
  resolution: null,
  ...shape,
});

test("an open proposal needs a decision: Accept is primary, Dismiss rejects with feedback", () => {
  const face = cardFace(
    card({ kind: "proposal", status: "open", actions: ["accept", "reject", "skip", "defer"] }),
  );
  assert.deepEqual(face.badge, { label: "Needs your decision.", tone: "decide" });
  assert.deepEqual(face.primary, { label: "Accept", action: "accept" });
  assert.deepEqual(face.dismiss, { action: "reject", asksFeedback: true });
  assert.equal(face.notNow, true);
});

test("a notification has nothing to decide: Ok acks, Dismiss skips", () => {
  const face = cardFace(
    card({ kind: "notification", status: "open", actions: ["ack", "skip", "defer"] }),
  );
  assert.deepEqual(face.badge, { label: "Nothing to decide.", tone: "quiet" });
  assert.deepEqual(face.primary, { label: "Ok", action: "ack" });
  assert.deepEqual(face.dismiss, { action: "skip", asksFeedback: false });
  assert.equal(face.notNow, true);
});

test("a proposal someone else resolved: Ok acks it, nothing to decide", () => {
  const face = cardFace(
    card({
      kind: "proposal",
      status: "resolved",
      outcome: "accepted",
      actions: ["ack", "skip", "defer"],
      resolution: RESOLUTION,
    }),
  );
  assert.deepEqual(face.badge, { label: "Already decided.", tone: "quiet" });
  assert.deepEqual(face.primary, { label: "Ok", action: "ack" });
  assert.deepEqual(face.dismiss, { action: "skip", asksFeedback: false });
});

test("an applying card offers no action but Reply", () => {
  const face = cardFace(card({ kind: "proposal", status: "applying", actions: [] }));
  assert.deepEqual(face.badge, { label: "Applying.", tone: "progress" });
  assert.equal(face.primary, null);
  assert.equal(face.dismiss, null);
  assert.equal(face.notNow, false);
});

test("a failed card says so; Ok acks it", () => {
  const face = cardFace(
    card({
      kind: "proposal",
      status: "failed",
      outcome: "accepted",
      actions: ["ack", "skip", "defer"],
      resolution: RESOLUTION,
    }),
  );
  assert.deepEqual(face.badge, { label: "It failed.", tone: "danger" });
  assert.deepEqual(face.primary, { label: "Ok", action: "ack" });
  assert.deepEqual(face.dismiss, { action: "skip", asksFeedback: false });
  assert.equal(face.notNow, true);
});

test("a read-only surface (no actions) shows the badge and no button", () => {
  const face = cardFace(card({ kind: "proposal", status: "open", actions: [] }));
  assert.equal(face.badge.label, "Needs your decision.");
  assert.equal(face.primary, null);
  assert.equal(face.dismiss, null);
  assert.equal(face.notNow, false);
});

test("an operation id reads as a sentence, never as snake_case", () => {
  assert.equal(operationLabel("set_catalog_override"), "Set catalog override");
  assert.equal(operationLabel("change_scorer"), "Change scorer");
  assert.equal(operationLabel("create_alert"), "Create alert");
  assert.equal(operationLabel(""), "");
});
