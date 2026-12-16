import assert from "node:assert/strict";
import { test } from "node:test";
import { STAGE_SEEN_MS, StageStore } from "@/lib/mcp/show/stage";

const content = { title: null, blocks: [], lines: [] };

test("a stage keeps where its view was last shown and when", () => {
  let now = 1_000;
  const stages = new StageStore(() => now);
  const stage = stages.open("p", content);
  assert.deepEqual(stages.presence(stage), { watched: false, shownAs: null, lastSeenAgoMs: null });

  stages.seen(stage, "inline");
  now += 2_000;
  assert.deepEqual(stages.presence(stage), { watched: true, shownAs: "inline", lastSeenAgoMs: 2_000 });

  // A read without a mode keeps the last one.
  stages.seen(stage);
  assert.equal(stages.presence(stage).shownAs, "inline");
  stages.seen(stage, "fullscreen");
  assert.equal(stages.presence(stage).shownAs, "fullscreen");
});

test("a stage nobody read for a minute counts as unwatched", () => {
  let now = 0;
  const stages = new StageStore(() => now);
  const stage = stages.open("p", content);
  stages.seen(stage, "inline");
  now = STAGE_SEEN_MS;
  assert.equal(stages.presence(stage).watched, true);
  now = STAGE_SEEN_MS + 1;
  assert.deepEqual(stages.presence(stage), {
    watched: false,
    shownAs: "inline",
    lastSeenAgoMs: STAGE_SEEN_MS + 1,
  });
  assert.equal(STAGE_SEEN_MS, 60_000);
});

test("set stores the model's line on what changed, and clears it when absent", () => {
  const stages = new StageStore(() => 0);
  const stage = stages.open("p", content);
  stages.set(stage.id, "p", { ...content, change: "Now split by model" });
  assert.equal(stages.get(stage.id, "p")?.change, "Now split by model");
  stages.set(stage.id, "p", content);
  assert.equal(stages.get(stage.id, "p")?.change, null);
});
