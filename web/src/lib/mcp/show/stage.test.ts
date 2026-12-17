import assert from "node:assert/strict";
import { test } from "node:test";
import { STAGE_PINNED_MS, StageStore } from "@/lib/mcp/show/stage";

const content = { title: null, blocks: [], lines: [] };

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
