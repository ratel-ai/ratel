import assert from "node:assert/strict";
import { test } from "node:test";
import { acceptWords, callText, cardFace, operationLabel, resolutionWord } from "./card-buttons";
import type { NeedsYouCard } from "./needs-you";

type Shape = Pick<
  NeedsYouCard,
  "kind" | "status" | "outcome" | "actions" | "resolution" | "action" | "fix" | "published"
>;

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
  action: null,
  fix: null,
  published: null,
  ...shape,
});

test("an open proposal needs a decision: Accept is primary, Dismiss rejects at once", () => {
  const face = cardFace(
    card({ kind: "proposal", status: "open", actions: ["accept", "reject", "skip", "defer"] }),
  );
  assert.deepEqual(face.badge, { label: "Needs your decision.", tone: "decide" });
  assert.deepEqual(face.primary, { label: "Accept", action: "accept" });
  assert.deepEqual(face.dismiss, { action: "reject" });
  assert.equal(face.notNow, true);
});

test("a tested Catalog prompt edit's card says that its approval publishes, and says the version once done", () => {
  const action = {
    operationId: "decide_fix_request",
    params: { requestId: "r1", outcome: "approved", publish: true },
  };
  const open = cardFace(
    card({ status: "open", actions: ["accept", "reject", "skip", "defer"], action }),
  );
  assert.deepEqual(open.primary, { label: "Apply fix", action: "accept" });
  assert.deepEqual(open.dismiss, { action: "reject" });
  assert.equal(callText(action).label, "Approve & publish the prompt edit");
  assert.equal(
    resolutionWord({
      status: "resolved",
      outcome: "accepted",
      action,
      published: { promptName: "support-agent", version: 2 },
    }),
    "Approved & published as v2",
  );
  assert.equal(
    resolutionWord({ status: "failed", outcome: "accepted", action, published: null }),
    "Tried to approve & publish, but it failed,",
  );
  assert.deepEqual(
    cardFace(
      card({
        status: "resolved",
        outcome: "accepted",
        action,
        published: { promptName: "support-agent", version: 2 },
      }),
    ).badge,
    { label: "Published as v2.", tone: "quiet" },
  );
  // A plain approval keeps its words.
  const plain = {
    operationId: "decide_fix_request",
    params: { requestId: "r1", outcome: "approved" },
  };
  assert.equal(
    cardFace(card({ status: "open", actions: ["accept", "reject"], action: plain })).primary?.label,
    "Approve fix",
  );
});

test("a fix's hand-off asks no approval: no Accept, and Dismiss is the member's own skip", () => {
  const face = cardFace(
    card({
      kind: "proposal",
      status: "open",
      actions: ["accept", "reject", "skip", "defer"],
      action: {
        operationId: "decide_fix_request",
        params: { requestId: "r1", outcome: "handed_off" },
      },
    }),
  );
  assert.deepEqual(face.badge, { label: "Hand it to your coding agent.", tone: "decide" });
  assert.equal(face.primary, null);
  assert.deepEqual(face.dismiss, { action: "skip" });
  assert.equal(face.notNow, true);
  assert.equal(
    callText({ operationId: "decide_fix_request", params: { outcome: "handed_off" } }).label,
    "Hand the fix to your coding agent",
  );
});

test("a hand-off card with its fix's prompt: the copy is its primary, and it accepts the hand-off", () => {
  const handoff = { label: "Copy prompt", text: "Merge the two tools." };
  const face = cardFace(
    card({
      kind: "proposal",
      status: "open",
      actions: ["accept", "reject", "skip", "defer"],
      action: {
        operationId: "decide_fix_request",
        params: { requestId: "r1", outcome: "handed_off" },
      },
      fix: { handoff } as NeedsYouCard["fix"],
    }),
  );
  assert.deepEqual(face.handoff, handoff);
  assert.equal(face.primary, null);
  assert.deepEqual(face.dismiss, { action: "skip" });
  // A member who cannot accept the card copies nothing from it: the panel still can.
  const readOnly = cardFace(
    card({
      kind: "proposal",
      status: "open",
      actions: ["skip", "defer"],
      action: {
        operationId: "decide_fix_request",
        params: { requestId: "r1", outcome: "handed_off" },
      },
      fix: { handoff } as NeedsYouCard["fix"],
    }),
  );
  assert.equal(readOnly.handoff, null);
});

const HANDOFF_CALL = {
  operationId: "decide_fix_request",
  params: { requestId: "r1", outcome: "handed_off" },
};

test("a hand-off card that a person did says Handed off, never Applying or Accepted", () => {
  const done = card({
    status: "resolved",
    outcome: "accepted",
    resolution: RESOLUTION,
    action: HANDOFF_CALL,
  });
  assert.deepEqual(cardFace(done).badge, { label: "Handed off.", tone: "quiet" });
  assert.equal(resolutionWord(done), "Handed off");
  const running = card({ status: "applying", outcome: "accepted", action: HANDOFF_CALL });
  assert.deepEqual(cardFace(running).badge, { label: "Handing off.", tone: "progress" });
  assert.equal(
    callText(HANDOFF_CALL).effect,
    "It records who handed the fix off and when. The fix is Handed off until it is marked shipped.",
  );
});

test("any other card keeps its words: Accepted, Rejected, Acked, failed", () => {
  assert.equal(resolutionWord(card({ status: "resolved", outcome: "accepted" })), "Accepted");
  assert.equal(resolutionWord(card({ status: "resolved", outcome: "rejected" })), "Rejected");
  assert.equal(resolutionWord(card({ status: "acknowledged" })), "Acked");
  assert.equal(resolutionWord(card({ status: "failed" })), "Accepted, but it failed,");
  // A hand-off that failed to record says so, not "Accepted".
  assert.equal(
    resolutionWord(card({ status: "failed", outcome: "accepted", action: HANDOFF_CALL })),
    "Tried to hand off, but it failed,",
  );
  // A hand-off that was skipped or rejected is not a hand-off.
  assert.equal(
    resolutionWord(card({ status: "resolved", outcome: "rejected", action: HANDOFF_CALL })),
    "Rejected",
  );
});

test("a notification has nothing to decide: Ok acks, Dismiss skips", () => {
  const face = cardFace(
    card({ kind: "notification", status: "open", actions: ["ack", "skip", "defer"] }),
  );
  assert.deepEqual(face.badge, { label: "Nothing to decide.", tone: "quiet" });
  assert.deepEqual(face.primary, { label: "Ok", action: "ack" });
  assert.deepEqual(face.dismiss, { action: "skip" });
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
  assert.deepEqual(face.dismiss, { action: "skip" });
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
  assert.deepEqual(face.dismiss, { action: "skip" });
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

test("a session id change says in plain words what it does", () => {
  const set = callText({
    operationId: "change_attribute_mapping",
    params: { concept: "session", action: "set", keys: ["order_ref"] },
  });
  assert.equal(set.label, "Use order_ref as the session id");
  assert.match(set.effect ?? "", /replaces each earlier custom attribute/);
  assert.match(set.effect ?? "", /new traces.*order_ref.*1 minute.*stored traces do not change/i);
  const two = callText({
    operationId: "change_attribute_mapping",
    params: { concept: "session", action: "set", keys: ["order_ref", "cart_ref"] },
  });
  assert.equal(two.label, "Use order_ref, then cart_ref as the session id");
  const removed = callText({
    operationId: "change_attribute_mapping",
    params: { concept: "session", action: "remove" },
  });
  assert.equal(removed.label, "Remove the custom session id");
  assert.match(removed.effect ?? "", /gen_ai\.conversation\.id.*stored traces do not change/i);
});

test("a decision mapping says in plain words what it does", () => {
  const set = callText({
    operationId: "change_attribute_mapping",
    params: {
      concept: "decision",
      action: "set",
      decision: {
        name: "Book relevance",
        input: "branch.seen",
        removed: "branch.out",
        after_tool: "search_books",
      },
    },
  });
  assert.equal(set.label, "Show the decision Book relevance in the session replay");
  assert.match(
    set.effect ?? "",
    /as a step, after the call to search_books\. It reads branch\.seen, branch\.out\..*stored traces too/,
  );
  const removed = callText({
    operationId: "change_attribute_mapping",
    params: { concept: "decision", action: "remove", name: "Book relevance" },
  });
  assert.equal(removed.label, "Stop showing the decision Book relevance");
});

test("a call with no words of its own, or with params it cannot read, keeps its operation label", () => {
  assert.deepEqual(callText({ operationId: "create_alert", params: { name: "x" } }), {
    label: "Create alert",
    effect: null,
  });
  for (const params of [
    { concept: "session", action: "set" },
    { concept: "session", action: "set", keys: [] },
    { concept: "session", action: "set", keys: [1] },
    { concept: "user", action: "set", keys: ["order_ref"] },
    { concept: "decision", action: "set", decision: { name: "x" } },
    { concept: "decision", action: "remove" },
  ])
    assert.deepEqual(callText({ operationId: "change_attribute_mapping", params }), {
      label: "Change attribute mapping",
      effect: null,
    });
});

test("the button says what an accept does, and the line under the evidence where it goes", () => {
  const words = (operationId: string, params: Record<string, unknown> = {}) =>
    acceptWords({ operationId, params });
  assert.deepEqual(words("change_alert", { action: "create" }), {
    verb: "Create alert",
    next: "You find it in Monitoring › Alerts.",
  });
  assert.equal(words("change_dashboard", { action: "create" }).verb, "Create dashboard");
  assert.equal(words("change_scorer", { action: "create" }).verb, "Add scorer");
  assert.deepEqual(words("change_alert", { action: "delete" }), {
    verb: "Delete alert",
    next: "It leaves Monitoring › Alerts.",
  });
  assert.equal(words("create_agent_routine").verb, "Create routine");
  assert.deepEqual(words("delete_agent_memory"), {
    verb: "Delete memory item",
    next: "It leaves Agent › Memory.",
  });
  assert.deepEqual(words("run_quality_analysis"), { verb: "Run quality analysis", next: null });
});

test("a call that can change what the agent does now says so", () => {
  const words = (operationId: string, params: Record<string, unknown> = {}) =>
    acceptWords({ operationId, params });
  assert.deepEqual(words("create_prompt", { status: "draft" }), {
    verb: "Create prompt",
    next: "You find it in Context › Prompts.",
  });
  assert.deepEqual(words("create_model", { status: "published" }), {
    verb: "Publish model",
    next: "Your agent gets it on its next check.",
  });
  assert.equal(words("publish_prompt").verb, "Publish prompt");
  assert.equal(words("publish_prompt", { version: 2 }).verb, "Restore prompt");
  assert.deepEqual(words("edit_prompt"), {
    verb: "Update prompt",
    next: "If it is published, your agent gets the change on its next check.",
  });
  assert.equal(words("create_skill", { skill: { status: "published" } }).verb, "Publish skill");
  assert.equal(words("create_skill", { skill: { name: "a" } }).verb, "Create skill");
  assert.deepEqual(words("import_skills", { skills: [{ name: "a" }, { status: "published" }] }), {
    verb: "Import and publish skills",
    next: "New ones go live. One that exists keeps its status, and a live one changes on the next check.",
  });
  assert.deepEqual(words("import_skills", { skills: [{ name: "a" }] }), {
    verb: "Import skills",
    next: "If one is published already, your agent gets the change on its next check.",
  });
  assert.equal(words("archive_skill").next, "Your agent no longer gets it from Ratel.");
});

test("a call with no short verb keeps Accept, and the line says what it runs", () => {
  const words = (operationId: string, params: Record<string, unknown> = {}) =>
    acceptWords({ operationId, params });
  assert.deepEqual(words("set_catalog_override"), {
    verb: null,
    next: "Accept runs: set catalog override.",
  });
  assert.equal(words("change_scorer", { action: "attach" }).verb, null);
  assert.equal(
    words("change_attribute_mapping", { concept: "session", action: "remove" }).verb,
    null,
  );
  assert.equal(
    cardFace(
      card({
        status: "open",
        actions: ["accept"],
        action: { operationId: "set_catalog_override", params: {} },
      }),
    ).primary?.label,
    "Accept",
  );
});

test("the line under the evidence never repeats the button", () => {
  const calls = [
    ["change_alert", { action: "create" }],
    ["change_dashboard", { action: "update" }],
    ["create_skill", {}],
    ["decide_fix_request", { outcome: "approved", publish: true }],
    ["decide_fix_request", { outcome: "approved" }],
  ] as const;
  for (const [operationId, params] of calls) {
    const { verb, next } = acceptWords({ operationId, params });
    assert.ok(verb && next);
    assert.ok(!next.toLowerCase().includes(verb.split(" ")[0]?.toLowerCase() ?? ""), next);
  }
});
