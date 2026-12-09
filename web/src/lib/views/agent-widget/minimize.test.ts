import assert from "node:assert/strict";
import { test } from "node:test";
import { dockLead, minimizePlan } from "./minimize";

const card = { left: 300, top: 100, width: 1000, height: 200 };
const slot = { left: 320, top: 340, width: 0, height: 36 };
const pill = { left: 620, top: 848, width: 200, height: 36 };
const parts = {
  head: { x: 20, y: 16 },
  titleShift: { x: 110, y: -26 },
  titleScale: 0.8125,
  titleCut: 240,
  miniWidth: 420,
};

test("the card is cut down to its mini card, and that part moves onto its place in the tray", () => {
  const { copy } = minimizePlan(card, slot, parts, "tray");
  assert.equal(copy[0]?.clipPath, "inset(0px 0px 0px 0px round 16px)");
  assert.equal(copy[0]?.transform, "translate(0px, 0px)");
  // The mini card starts 10 px left of the tag and 8 px above it, and is as wide as it is drawn.
  assert.equal(copy.at(-1)?.clipPath, "inset(8px 570px 156px 10px round 18px)");
  // (310, 108) on the screen goes to the place's corner (320, 340).
  assert.equal(copy.at(-1)?.transform, "translate(10px, 232px)");
});

test("into the tray the card never fades: the mini card that takes its place looks the same", () => {
  const { copy } = minimizePlan(card, slot, parts, "tray");
  assert.ok(copy.every((frame) => (frame.opacity ?? 1) === 1));
});

test("into the pill the card is cut to the pill's size and fades as the pill takes over", () => {
  const { copy } = minimizePlan(card, pill, parts, "pill");
  const arrived = copy.find((frame) => frame.clipPath && frame !== copy[0]);
  assert.equal(arrived?.clipPath, "inset(8px 790px 156px 10px round 18px)");
  assert.equal(arrived?.transform, "translate(310px, 740px)");
  assert.equal(arrived?.opacity, 1);
  assert.equal(copy.at(-1)?.opacity, 0);
});

test("nothing of the card's surface is scaled, and the whole takes 350 to 600 ms", () => {
  const plan = minimizePlan(card, slot, parts, "tray");
  assert.ok(plan.copy.every((frame) => !/scale/.test(frame.transform ?? "")));
  assert.ok(plan.duration >= 350 && plan.duration <= 600);
});

test("the title goes beside the tag and gets as small as the mini card's, then the two change places", () => {
  const { title, full, mini } = minimizePlan(card, slot, parts, "tray");
  assert.equal(title[0]?.transform, "translate(0px, 0px) scale(1)");
  assert.equal(title.at(-1)?.transform, "translate(110px, -26px) scale(0.8125)");
  // The title is cut to the length of the mini card's: no long title shows over the reply.
  assert.equal(title[0]?.clipPath, "inset(0px 0px 0px 0px)");
  assert.equal(title.at(-1)?.clipPath, "inset(0px 240px 0px 0px)");
  // The title is in its place and at its size before the swap starts.
  const settled = title.find((frame) => frame.transform === title.at(-1)?.transform);
  const swap = full.find((frame) => frame.opacity === 1 && (frame.offset ?? 0) > 0);
  assert.ok((settled?.offset ?? 1) <= (swap?.offset ?? 0));
  // A crossfade: the card's own tag and title go as the mini card's come.
  assert.deepEqual(
    full.map((frame) => frame.opacity),
    mini.map((frame) => 1 - (frame.opacity ?? 0)),
  );
  assert.equal(full.at(-1)?.opacity, 0);
  assert.equal(mini.at(-1)?.opacity, 1);
});

test("the body fades out early, so only the mini card arrives", () => {
  const { body } = minimizePlan(card, slot, parts, "tray");
  assert.equal(body[0]?.opacity, 1);
  assert.ok((body.find((frame) => frame.opacity === 0)?.offset ?? 1) <= 0.5);
  assert.equal(body.at(-1)?.opacity, 0);
});

test("the dock starts while the tray is still in view: some way under the top bar", () => {
  // The tray rests 351 px down the page: it hands over 160 px from the top.
  assert.equal(dockLead(351), 160);
  // A tray that rests high leaves room to be whole at the top of the page.
  assert.equal(dockLead(150), 126);
  // Never above the top bar's own height.
  assert.equal(dockLead(70), 64);
  assert.equal(dockLead(0), 64);
});
