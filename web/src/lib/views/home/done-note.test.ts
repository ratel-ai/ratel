import assert from "node:assert/strict";
import { test } from "node:test";
import { doneNote, sealWord } from "./done-note";

const card = (over: Record<string, unknown>) => ({
  id: "c1",
  title: "Alert on hourly spend",
  status: "resolved",
  outcome: "accepted",
  threadHref: "/project/p/agent?thread=t1",
  effects: [],
  ...over,
});

test("an accepted card that created an alert says so, with what to light up", () => {
  const effects = [{ entity: "alert:a1", change: "created", label: "Hourly spend" }];
  assert.deepEqual(doneNote(card({ effects }) as never), {
    kind: "applied",
    word: "Alert created",
    title: "Alert on hourly spend",
    effects,
    href: "/project/p/agent?thread=t1",
  });
});

test("an alert changed or removed, and any other change applied", () => {
  const word = (effects: unknown[]) => doneNote(card({ effects }) as never)?.word;
  assert.equal(word([{ entity: "alert:a1", change: "updated" }]), "Alert changed");
  assert.equal(word([{ entity: "alert:a1", change: "resolved" }]), "Alert removed");
  assert.equal(word([]), "Applied");
});

test("a card still being applied says it is accepted and running", () => {
  const note = doneNote(card({ status: "applying", outcome: "accepted" }) as never);
  assert.equal(note?.kind, "applying");
  assert.equal(note?.word, "Accepted, applying");
});

test("a fix's hand-off says it was sent to the coding agent, never Applied", () => {
  const action = { operationId: "decide_fix_request", params: { outcome: "handed_off" } };
  for (const status of ["resolved", "applying"]) {
    const note = doneNote(card({ status, action }) as never);
    assert.equal(note?.kind, "handed_off", status);
    assert.equal(note?.word, "Sent to your coding agent", status);
  }
});

test("an Approve & publish names the version it made live", () => {
  const action = {
    operationId: "decide_fix_request",
    params: { requestId: "r1", outcome: "approved", publish: true },
  };
  const note = doneNote(
    card({ action, published: { promptName: "meridian-refunds", version: 2 } }) as never,
  );
  assert.equal(note?.kind, "applied");
  assert.equal(note?.word, "Published as v2");
  assert.equal(
    doneNote(card({ status: "applying", action }) as never)?.word,
    "Approved, publishing",
  );
});

test("Ok on an answer or an update: read", () => {
  const note = doneNote(card({ status: "acknowledged", outcome: null }) as never);
  assert.equal(note?.kind, "read");
  assert.equal(note?.word, "Marked as read");
});

test("a card that is still open, or was refused, says nothing here", () => {
  assert.equal(doneNote(card({ status: "open", outcome: null }) as never), null);
  assert.equal(doneNote(card({ status: "resolved", outcome: "rejected" }) as never), null);
});

test("the seal on a card says its note in one word", () => {
  const words = {
    Applied: "Applied",
    "Alert created": "Created",
    "Alert removed": "Removed",
    "Accepted, applying": "Accepted",
    "Approved, publishing": "Approved",
    "Published as v2": "Published",
    "Sent to your coding agent": "Sent",
    "Marked as read": "Read",
  };
  for (const [word, seal] of Object.entries(words)) assert.equal(sealWord({ word }), seal);
});
