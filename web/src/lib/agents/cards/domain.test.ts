import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  type CardEvent,
  type CardState,
  contentKey,
  decideFinding,
  memberActions,
  type OrderableCard,
  orderCards,
  transition,
  visibleTo,
} from "./domain";

const AT = new Date("2026-11-30T10:00:00Z");
const by = (who: string) => ({ by: who, name: who.toUpperCase(), via: "ui" as const, at: AT });

const proposal = (status: CardState["status"] = "open"): CardState => ({
  kind: "proposal",
  status,
  outcome: null,
  resolution: null,
});
const notification = (status: CardState["status"] = "open"): CardState => ({
  ...proposal(status),
  kind: "notification",
});

function apply(state: CardState, event: CardEvent): CardState {
  const result = transition(state, event);
  assert.ok(result.ok, JSON.stringify(result));
  return result.state;
}

describe("transition", () => {
  test("accept moves an open proposal to applying and records the approver", () => {
    const next = apply(proposal(), { type: "accept", ...by("ana") });
    assert.equal(next.status, "applying");
    assert.equal(next.outcome, "accepted");
    assert.deepEqual(next.resolution, {
      by: "ana",
      name: "ANA",
      via: "ui",
      at: AT,
      how: "accepted",
    });
  });

  test("applied resolves an applying card; apply_failed fails it", () => {
    const applying = apply(proposal(), { type: "accept", ...by("ana") });
    assert.equal(apply(applying, { type: "applied" }).status, "resolved");
    const failed = apply(applying, { type: "apply_failed" });
    assert.equal(failed.status, "failed");
    assert.equal(failed.resolution?.by, "ana");
  });

  test("reject resolves an open proposal as rejected", () => {
    const next = apply(proposal(), { type: "reject", ...by("ben") });
    assert.equal(next.status, "resolved");
    assert.equal(next.outcome, "rejected");
    assert.equal(next.resolution?.how, "rejected");
  });

  test("ack acknowledges an open notification", () => {
    const next = apply(notification(), { type: "ack", ...by("ana") });
    assert.equal(next.status, "acknowledged");
    assert.equal(next.resolution?.how, "acknowledged");
  });

  test("the first resolution wins: a second answers already_resolved with who, how and when", () => {
    const accepted = apply(proposal(), { type: "accept", ...by("ana") });
    for (const event of [
      { type: "accept", ...by("ben") },
      { type: "reject", ...by("ben") },
    ] as const) {
      const result = transition(accepted, event);
      assert.deepEqual(result, {
        ok: false,
        reason: "already_resolved",
        status: "applying",
        resolution: { by: "ana", name: "ANA", via: "ui", at: AT, how: "accepted" },
      });
    }
    const acked = apply(notification(), { type: "ack", ...by("ana") });
    const again = transition(acked, { type: "ack", ...by("ben") });
    assert.equal(again.ok, false);
    assert.equal(!again.ok && again.reason, "already_resolved");
  });

  test("the kind decides the actions: a notification is acked, a proposal accepted or rejected", () => {
    assert.equal(transition(notification(), { type: "accept", ...by("ana") }).ok, false);
    assert.equal(transition(notification(), { type: "reject", ...by("ana") }).ok, false);
    const result = transition(proposal(), { type: "ack", ...by("ana") });
    assert.equal(!result.ok && result.reason, "not_applicable");
  });

  test("applied and apply_failed need an applying card", () => {
    assert.equal(transition(proposal(), { type: "applied" }).ok, false);
    assert.equal(transition(proposal("resolved"), { type: "apply_failed" }).ok, false);
  });

  test("supersede and expire close an open or failed card, not one that is applying", () => {
    assert.equal(apply(proposal(), { type: "supersede" }).status, "superseded");
    assert.equal(apply(notification(), { type: "expire" }).status, "expired");
    assert.equal(apply(proposal("failed"), { type: "expire" }).status, "expired");
    const applying = transition(proposal("applying"), { type: "expire" });
    assert.equal(!applying.ok && applying.reason, "not_applicable");
    for (const status of ["resolved", "acknowledged", "superseded", "expired"] as const) {
      const result = transition(proposal(status), { type: "supersede" });
      assert.equal(!result.ok && result.reason, "already_resolved", status);
    }
  });
});

describe("visibleTo", () => {
  const now = new Date("2026-11-30T12:00:00Z");

  test("skip, ack and resolved_by_me hide a card from that member only", () => {
    assert.equal(visibleTo({ status: "open" }, undefined, now), true);
    for (const status of ["skipped", "acked", "resolved_by_me"] as const) {
      assert.equal(visibleTo({ status: "open" }, { status, deferredUntil: null }, now), false);
    }
    assert.equal(visibleTo({ status: "open" }, { status: "seen", deferredUntil: null }, now), true);
  });

  test("a deferred card comes back at its time", () => {
    const later = { status: "deferred" as const, deferredUntil: new Date("2026-11-30T13:00:00Z") };
    assert.equal(visibleTo({ status: "open" }, later, now), false);
    assert.equal(visibleTo({ status: "open" }, later, new Date("2026-11-30T13:00:00Z")), true);
  });

  test("superseded and expired cards leave every list", () => {
    assert.equal(visibleTo({ status: "superseded" }, undefined, now), false);
    assert.equal(visibleTo({ status: "expired" }, undefined, now), false);
  });
});

describe("orderCards", () => {
  const card = (
    id: string,
    kind: OrderableCard["kind"],
    severity: OrderableCard["severity"],
    minutesAgo: number,
    status: OrderableCard["status"] = "open",
  ): OrderableCard => ({
    id,
    kind,
    status,
    severity,
    updatedAt: new Date(AT.getTime() - minutesAgo * 60_000),
  });

  test("open proposals first, then ack-only cards; severity, then recency in each group", () => {
    const cards = [
      card("n-high", "notification", "high", 1),
      card("p-low", "proposal", "low", 1),
      card("p-high-old", "proposal", "high", 30),
      card("p-high-new", "proposal", "high", 5),
      card("p-applying", "proposal", "critical", 1, "applying"),
      card("n-low", "notification", "low", 0),
    ];
    assert.deepEqual(
      orderCards(cards, []).map((c) => c.id),
      ["p-high-new", "p-high-old", "p-low", "p-applying", "n-high", "n-low"],
    );
  });

  test("an ack-only card that is context for an open proposal sorts right after it", () => {
    const cards = [
      card("p-high", "proposal", "high", 1),
      card("p-low", "proposal", "low", 1),
      card("n-ctx", "notification", "info", 60),
      card("n-other", "notification", "critical", 1),
    ];
    const links = [{ fromCardId: "n-ctx", toCardId: "p-low", kind: "context_for" as const }];
    assert.deepEqual(
      orderCards(cards, links).map((c) => c.id),
      ["p-high", "p-low", "n-ctx", "n-other"],
    );
  });

  test("context for several proposals sorts after the first; supersedes links do not move cards", () => {
    const cards = [
      card("p-a", "proposal", "high", 1),
      card("p-b", "proposal", "medium", 1),
      card("n-ctx", "notification", "low", 1),
      card("n-old", "notification", "low", 90),
    ];
    const links = [
      { fromCardId: "n-ctx", toCardId: "p-b", kind: "context_for" as const },
      { fromCardId: "n-ctx", toCardId: "p-a", kind: "context_for" as const },
      { fromCardId: "n-old", toCardId: "p-b", kind: "supersedes" as const },
    ];
    assert.deepEqual(
      orderCards(cards, links).map((c) => c.id),
      ["p-a", "n-ctx", "p-b", "n-old"],
    );
  });

  test("a proposal that is context for another keeps its own place", () => {
    const cards = [card("p-a", "proposal", "high", 1), card("p-b", "proposal", "low", 1)];
    const links = [{ fromCardId: "p-a", toCardId: "p-b", kind: "context_for" as const }];
    assert.deepEqual(
      orderCards(cards, links).map((c) => c.id),
      ["p-a", "p-b"],
    );
  });
});

describe("decideFinding", () => {
  const base = {
    severity: "medium" as const,
    live: undefined,
    createdToday: 0,
    dailyCap: 3,
    minSeverity: "low" as const,
  };

  test("a finding with the dedupe key of an open card updates it, even at the cap", () => {
    assert.deepEqual(
      decideFinding({
        ...base,
        live: { id: "c1", status: "open", sameCall: true },
        createdToday: 3,
      }),
      {
        action: "update",
        cardId: "c1",
      },
    );
  });

  test("a card that is applying is left as it is", () => {
    assert.deepEqual(
      decideFinding({ ...base, live: { id: "c1", status: "applying", sameCall: false } }),
      {
        action: "unchanged",
        cardId: "c1",
        reason: "applying",
      },
    );
  });

  test("a finding that changes the call of an open card supersedes it with a new card, even at the cap", () => {
    assert.deepEqual(
      decideFinding({
        ...base,
        live: { id: "c1", status: "open", sameCall: false },
        createdToday: 3,
      }),
      { action: "supersede", cardId: "c1" },
    );
  });

  test("a new card needs the minimum severity and room under the daily cap", () => {
    assert.deepEqual(decideFinding(base), { action: "create" });
    const low = decideFinding({ ...base, severity: "info" });
    assert.equal(low.action === "refuse" && low.reason, "below_min_severity");
    const capped = decideFinding({ ...base, createdToday: 3 });
    assert.equal(capped.action === "refuse" && capped.reason, "daily_cap");
  });
});

describe("memberActions", () => {
  test("a fix's hand-off has nothing to reject: accept (the hand-off), skip and defer", () => {
    const action = {
      operationId: "decide_fix_request",
      params: { requestId: "r1", outcome: "handed_off" },
    };
    assert.deepEqual(memberActions({ kind: "proposal", status: "open", action }), [
      "accept",
      "skip",
      "defer",
    ]);
    // An approval of a fix keeps its reject.
    assert.ok(
      memberActions({
        kind: "proposal",
        status: "open",
        action: { ...action, params: { requestId: "r1", outcome: "approved" } },
      }).includes("reject"),
    );
  });

  test("the buttons follow the kind and the state", () => {
    assert.deepEqual(memberActions({ kind: "proposal", status: "open" }), [
      "accept",
      "reject",
      "skip",
      "defer",
    ]);
    assert.deepEqual(memberActions({ kind: "notification", status: "open" }), [
      "ack",
      "skip",
      "defer",
    ]);
    assert.deepEqual(memberActions({ kind: "proposal", status: "resolved" }), [
      "ack",
      "skip",
      "defer",
    ]);
    assert.deepEqual(memberActions({ kind: "proposal", status: "failed" }), [
      "ack",
      "skip",
      "defer",
    ]);
    assert.deepEqual(memberActions({ kind: "proposal", status: "applying" }), []);
    assert.deepEqual(memberActions({ kind: "notification", status: "expired" }), []);
  });
});

describe("what the member read", () => {
  const card = {
    kind: "proposal" as const,
    title: "Add a scorer for refunds",
    summary: "Refund answers are not scored.",
    why: null,
    action: { operationId: "change_scorer", params: { name: "refunds", weight: 1 } },
  };

  test("the same words and call read the same, whatever the order of the params", () => {
    assert.equal(
      contentKey(card),
      contentKey({
        ...card,
        action: { operationId: "change_scorer", params: { weight: 1, name: "refunds" } },
      }),
    );
  });

  test("another summary or another call reads as changed", () => {
    assert.notEqual(contentKey(card), contentKey({ ...card, summary: "Still not scored." }));
    assert.notEqual(
      contentKey(card),
      contentKey({
        ...card,
        action: { operationId: "change_scorer", params: { name: "returns" } },
      }),
    );
  });
});
