import assert from "node:assert/strict";
import { test } from "node:test";
import {
  STAGE_JUST_DRAWN_MS,
  STAGE_PINNED_MS,
  STAGE_SEEN_MS,
  StageStore,
} from "@/lib/mcp/show/stage";

const content = { title: null, blocks: [], lines: [] };

test("a stage keeps where its view was last shown and when", () => {
  let now = 1_000;
  const stages = new StageStore(() => now);
  const stage = stages.open("p", content);
  assert.deepEqual(stages.presence(stage), { watched: false, shownAs: null, lastSeenAgoMs: null });

  stages.seen(stage, "inline");
  now += 2_000;
  assert.deepEqual(stages.presence(stage), {
    watched: true,
    shownAs: "inline",
    lastSeenAgoMs: 2_000,
  });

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

test("a stage is seen when one of its views is open in the panel or on screen inline", () => {
  let now = 0;
  const stages = new StageStore(() => now);
  const stage = stages.open("p", content);
  now = STAGE_JUST_DRAWN_MS + 1;
  // Nobody has read it since it was drawn: a new card.
  assert.deepEqual(stages.decide(stage), { edit: false, reason: "nobody_watching" });

  stages.seen(stage, "fullscreen", { viewId: "a", inView: true });
  assert.deepEqual(stages.decide(stage), { edit: true, reason: "panel_open" });

  stages.seen(stage, "inline", { viewId: "a", inView: false });
  assert.deepEqual(stages.decide(stage), { edit: false, reason: "not_in_view" });

  // A second card of the same stage, on screen, is enough.
  stages.seen(stage, "inline", { viewId: "b", inView: true });
  assert.deepEqual(stages.decide(stage), { edit: true, reason: "on_screen" });

  now += STAGE_SEEN_MS + 1;
  assert.deepEqual(stages.decide(stage), { edit: false, reason: "nobody_watching" });
});

test("a card just drawn counts as seen before its view has read it", () => {
  let now = 0;
  const stages = new StageStore(() => now);
  const stage = stages.open("p", content);
  now = STAGE_JUST_DRAWN_MS;
  assert.deepEqual(stages.decide(stage), { edit: true, reason: "just_drawn" });
});

test("show goes to the card pinned in the panel: the caller's own, else the one pinned in the project", () => {
  let now = 0;
  const stages = new StageStore(() => now);
  const mine = stages.open("p", content, "chat-a");
  const other = stages.open("p", content, "chat-b");
  assert.equal(stages.pinnedFor("p", "chat-a"), null, "nothing is pinned yet");

  stages.seen(mine, "inline", { viewId: "v1", inView: true });
  assert.equal(stages.pinnedFor("p", "chat-a"), null, "a card on screen in the chat is not pinned");

  now += 1_000;
  stages.seen(mine, "fullscreen", { viewId: "v1", inView: true });
  stages.seen(other, "fullscreen", { viewId: "v2", inView: true });
  assert.equal(stages.pinnedFor("p", "chat-a")?.id, mine.id);
  assert.equal(stages.pinnedFor("q", "chat-a"), null, "another project's call");
  assert.equal(stages.pinnedFor("p", "chat-c"), null, "two cards pinned, neither this caller's");

  // The host opened a new session for the same chat: the one card pinned in the project.
  stages.seen(other, "inline", { viewId: "v2", inView: true });
  assert.equal(stages.pinnedFor("p", "chat-c")?.id, mine.id);

  // Unpinned: the view's last report is inline again.
  now += 1_000;
  stages.seen(mine, "inline", { viewId: "v1", inView: true });
  assert.equal(stages.pinnedFor("p", "chat-a"), null);

  // A panel that stopped reading (closed, or the chat left) no longer counts.
  stages.seen(mine, "fullscreen", { viewId: "v1", inView: true });
  now += STAGE_PINNED_MS + 1;
  assert.equal(stages.pinnedFor("p", "chat-a"), null);
});
