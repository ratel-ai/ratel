import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { budgetMeter } from "./meter";

describe("budgetMeter", () => {
  it("is null while the agent has budget and no warning", () => {
    assert.equal(budgetMeter({ allowed: true }), null);
  });

  it("shows the used share of a warning, on the organization budget", () => {
    const meter = budgetMeter({
      allowed: true,
      warning: { cap: "organization", usedShare: 0.976, resetsAt: "2026-12-16T14:31:34.000Z" },
    });
    assert.deepEqual(meter, {
      title: "Weekly agent budget",
      percent: 98,
      status: "98% used",
      tone: "warning",
      resets: "Resets Wed 16 Dec",
    });
  });

  it("names the personal budget", () => {
    const meter = budgetMeter({
      allowed: true,
      warning: { cap: "user", usedShare: 0.81, resetsAt: null },
    });
    assert.equal(meter?.title, "Your weekly agent budget");
    assert.equal(meter?.resets, null);
  });

  it("is full and stopped when the cap refused", () => {
    const meter = budgetMeter({
      allowed: false,
      cap: "organization",
      resetsAt: "2026-12-16T14:31:34.000Z",
      message: "This organization used its free weekly agent budget of $2.30.",
    });
    assert.equal(meter?.percent, 100);
    assert.equal(meter?.status, "Limit reached");
    assert.equal(meter?.tone, "danger");
  });

  it("never shows 100% used before the cap refuses", () => {
    const meter = budgetMeter({
      allowed: true,
      warning: { cap: "organization", usedShare: 0.998, resetsAt: null },
    });
    assert.equal(meter?.percent, 99);
  });
});
