import assert from "node:assert/strict";
import { test } from "node:test";
import { buildNotifyOf, channelListed, notifyForReader } from "./notify";

test("a DM choice is for the person who makes it; a channel needs a channel id", () => {
  assert.deepEqual(buildNotifyOf({ kind: "dm" }, "user_ana"), {
    ok: true,
    notify: { kind: "dm", userId: "user_ana" },
  });
  assert.deepEqual(buildNotifyOf({ kind: "dm" }, null), { ok: false, error: "no_person" });
  assert.deepEqual(buildNotifyOf({ kind: "channel", channelId: "C0000007" }, null), {
    ok: true,
    notify: { kind: "channel", channelId: "C0000007" },
  });
  assert.deepEqual(buildNotifyOf({ kind: "channel", channelId: "U0000042" }, "user_ana"), {
    ok: false,
    error: "bad_channel",
  });
  assert.deepEqual(buildNotifyOf(null, "user_ana"), { ok: true, notify: null });
});

test("a reader sees only their own DM as theirs, and never another person's id", () => {
  assert.deepEqual(notifyForReader({ kind: "dm", userId: "user_ana" }, "user_ana"), {
    kind: "dm",
    mine: true,
  });
  assert.deepEqual(notifyForReader({ kind: "dm", userId: "user_ana" }, "user_bo"), {
    kind: "dm",
    mine: false,
  });
  assert.deepEqual(notifyForReader({ kind: "channel", channelId: "C0000007" }, "user_bo"), {
    kind: "channel",
    channelId: "C0000007",
  });
  assert.equal(notifyForReader(null, "user_bo"), null);
});

test("a channel choice must be a channel that the app lists", () => {
  const channels = [{ id: "C0000007" }];
  assert.equal(channelListed({ kind: "channel", channelId: "C0000007" }, channels), true);
  assert.equal(channelListed({ kind: "channel", channelId: "C0000099" }, channels), false);
  assert.equal(channelListed({ kind: "dm" }, []), true, "a DM needs no channel");
  assert.equal(channelListed(null, []), true);
});
