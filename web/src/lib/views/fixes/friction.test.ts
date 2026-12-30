import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { EffectList } from "@/components/console/fixes/FixCells";
import { render, visibleText } from "@/lib/views/tasks/test-support";
import { frictionText, needsFriction, withFriction } from "./friction";
import type { Fix, FixesModel } from "./types";

/** The friction a fix takes away, matched by the session issues it resolves. */

const ID = "error_group:update_doc|k";
const fix = (id: string, problemId?: string) =>
  ({ id, issues: [{ id: `ref-${id}`, ...(problemId ? { problemId } : {}) }] }) as unknown as Fix;
const modelOf = (...open: Fix[]) => ({ open }) as unknown as FixesModel;

const task = (taskId: string, result: string) => ({ taskId, result, priced: null });
const REPORT = {
  tasks: [
    ...Array.from({ length: 8 }, (_, n) => task(`c${n}`, "completed")),
    task("f1", "completed_after_friction"),
    task("f2", "completed_after_friction"),
  ],
  matched: new Map([["f1", { main: ID, also: [] }]]),
} as unknown as Parameters<typeof withFriction>[1];

test("only the fix whose issue slowed tasks down gets a friction", () => {
  const model = modelOf(fix("a", ID), fix("b", "error_group:other|k"), fix("c"));
  assert.equal(needsFriction(model), true);
  assert.deepEqual(
    withFriction(model, REPORT).open.map((item) => item.friction),
    [{ from: "20%", to: "10%" }, undefined, undefined],
  );
});

test("no session issue asks for no read, and an unread report changes nothing", () => {
  assert.equal(needsFriction(modelOf(fix("c"))), false);
  const model = modelOf(fix("a", ID));
  assert.equal(withFriction(model, null), model);
});

test("the panel says it in words with its icon, after the savings and without any", () => {
  const friction = { from: "20%", to: "10%" };
  const html = render(createElement(EffectList, { effect: null, gain: null, friction }));
  assert.match(html, /lucide-traffic-cone/);
  assert.match(visibleText(html), /Friction 20% → 10%/);
  assert.equal(frictionText(friction), "Friction from 20% to 10% of tasks");
});
