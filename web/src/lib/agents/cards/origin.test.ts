import assert from "node:assert/strict";
import { test } from "node:test";
import { ORIGIN_QUOTE_MAX, pickOrigin } from "./origin";

const at = (minute: number) => new Date(Date.UTC(2026, 10, 30, 10, minute));

test("a member's message is the origin, its text parts joined on one line", () => {
  assert.deepEqual(
    pickOrigin(null, {
      parts: [
        { type: "text", text: "Why do refunds\nfail?" },
        { type: "ack", messageId: "m", decision: "steer" },
        { type: "text", text: "Fix it." },
      ],
      by: "Ada",
      at: at(1),
    }),
    { kind: "request", text: "Why do refunds fail? Fix it.", by: "Ada", at: at(1) },
  );
});

test("a long message is cut with an ellipsis", () => {
  const origin = pickOrigin(null, {
    parts: [{ type: "text", text: "a".repeat(400) }],
    by: null,
    at: at(1),
  });
  assert.equal(origin?.kind, "request");
  assert.equal(origin?.kind === "request" && origin.text.length, ORIGIN_QUOTE_MAX);
  assert.ok(origin?.kind === "request" && origin.text.endsWith("…"));
});

test("a routine run is the origin, with the event of an event run", () => {
  assert.deepEqual(
    pickOrigin(
      {
        name: "Watch errors",
        trigger: "event",
        runKey: "event:0:2026-11-30T10:00:00.000Z",
        triggers: [{ source: "alerts", type: "alert.fired" }],
        at: at(1),
      },
      null,
    ),
    { kind: "routine", name: "Watch errors", trigger: "event", event: "alert.fired", at: at(1) },
  );
  assert.deepEqual(
    pickOrigin({ name: "Weekly", trigger: "schedule", runKey: "schedule:2026", at: at(1) }, null),
    { kind: "routine", name: "Weekly", trigger: "schedule", event: null, at: at(1) },
  );
});

test("an event run names the event type of its trigger, read by the index in its run key", () => {
  const triggers = [
    { source: "github", type: "github.push" },
    { source: "github", type: "github.deployment" },
  ];
  assert.deepEqual(
    pickOrigin(
      {
        name: "Code change watch",
        trigger: "event",
        runKey: "event:1:2026-12-01T19:00:00.000Z",
        triggers,
        at: at(1),
      },
      null,
    ),
    {
      kind: "routine",
      name: "Code change watch",
      trigger: "event",
      event: "github.deployment",
      at: at(1),
    },
  );
});

test("an event run whose trigger is gone, or with no triggers, names no event, never its index", () => {
  for (const triggers of [undefined, [], [{ source: "github" }], "not a list"]) {
    const origin = pickOrigin(
      {
        name: "Code change watch",
        trigger: "event",
        runKey: "event:0:2026-12-01T19:00:00.000Z",
        triggers,
        at: at(1),
      },
      null,
    );
    assert.equal(origin?.kind === "routine" && origin.event, null);
  }
});

test("with both, the later one wins; a message with no text does not count", () => {
  const routine = { name: "Weekly", trigger: "schedule", runKey: null, at: at(1) };
  const asked = { parts: [{ type: "text", text: "And costs?" }], by: "Ada", at: at(5) };
  assert.equal(pickOrigin(routine, asked)?.kind, "request");
  assert.equal(pickOrigin({ ...routine, at: at(9) }, asked)?.kind, "routine");
  assert.equal(pickOrigin(routine, { ...asked, parts: [] })?.kind, "routine");
  assert.equal(pickOrigin(null, null), null);
});
