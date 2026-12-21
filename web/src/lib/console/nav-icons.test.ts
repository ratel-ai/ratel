import assert from "node:assert/strict";
import { test } from "node:test";
import { ListChecks, Plug } from "lucide-react";
import { MotionBuilding, MotionHeartPulse } from "@/components/console/shell/motion";
import { NAV_ICONS } from "@/components/console/shell/nav-icons";
import { SleepingBot } from "@/components/console/shell/SleepingBot";

// Rows with a hover scene draw their Lucide glyph cut into parts (`shell/motion/`).
test("Tasks uses ListChecks and Agent health keeps the heart pulse", () => {
  assert.equal(NAV_ICONS.tasks, ListChecks);
  assert.equal(NAV_ICONS.health, MotionHeartPulse);
});

test("the APIs row is a plug and Projects a building, as upstream's rail", () => {
  assert.equal(NAV_ICONS.apis, Plug);
  assert.equal(NAV_ICONS.projects, MotionBuilding);
});

test("Hallucinations is a sleeping robot head, its own glyph", () => {
  assert.equal(NAV_ICONS.hallucinations, SleepingBot);
});

test("no two rail items share a glyph", () => {
  const glyphs = Object.values(NAV_ICONS);
  assert.equal(new Set(glyphs).size, glyphs.length);
});
