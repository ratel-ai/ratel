import assert from "node:assert/strict";
import { test } from "node:test";
import type { Problem, ProblemKind } from "@/lib/readings/trace-problems/types";
import { expectedEffect, expectedEffectNote, targetText } from "./expected-effect";
import type { StoredWaste } from "./session-effect";

/** A fix's expected effect: the number it should move, from now to its target, and the part of today's waste that saves. */

const problem = (
  kind: ProblemKind,
  metrics: Problem["metrics"],
  over: Partial<Problem> = {},
): Problem => ({
  id: `${kind}:x`,
  kind,
  subjectKey: "x",
  toolIds: ["x"],
  severity: "high",
  occurrences: 10,
  calls: 40,
  sessions: 12,
  toolMs: 0,
  argsBytes: 0,
  costUsd: null,
  tokens: 0,
  firstSeenAt: 0,
  lastSeenAt: 0,
  examples: [],
  metrics,
  ...over,
});
const WASTE: StoredWaste = {
  share: 0.4,
  calls: 40,
  failedCalls: 40,
  ms: 60_000,
  bytes: 0,
  tokens: 100_000,
  tokensMeasured: true,
  usd: 2,
};

test("an error that should not happen at all saves all it wastes; the target is said", () => {
  const error = problem(
    "error_group",
    { toolCalls: 400, toolFailures: 40, otherToolsRate: 0.02 },
    {
      error: { key: "k", template: "Field is required", errorClass: "validation", noDetail: false },
    },
  );
  const effect = expectedEffect(error, WASTE);
  assert.equal(effect.share, 1);
  assert.deepEqual(effect.waste, WASTE);
  assert.equal(
    targetText(effect.target!),
    "Share of x's calls failing with this message: from 10% to 0%",
  );
  assert.equal(
    expectedEffectNote(effect, "at most"),
    "if share of x's calls failing with this message: from 10% to 0%",
  );
});

test("a service failing is brought to the project's other tools' rate: the waste in that share", () => {
  const outage = problem(
    "error_group",
    { toolCalls: 400, toolFailures: 40, otherToolsRate: 0.025 },
    {
      calls: 40,
      error: { key: "k", template: "Internal server error", errorClass: "server", noDetail: false },
    },
  );
  const effect = expectedEffect(outage, WASTE);
  // From 10% to 2.5%: three quarters of it.
  assert.equal(effect.share, 0.75);
  assert.deepEqual(
    [effect.waste!.calls, effect.waste!.ms, effect.waste!.tokens, effect.waste!.usd],
    [30, 45_000, 75_000, 1.5],
  );
});

test("a harness, or a change from one day on, saves what it measured over its control", () => {
  const harness = expectedEffect(
    problem("segment_outlier", {
      segment: "codex",
      rate: 0.21,
      otherRate: 0.02,
      excessFailures: 263,
    }),
    null,
  );
  assert.deepEqual(
    [harness.waste!.calls, harness.waste!.failedCalls, harness.target!.goal],
    [263, 263, 0.02],
  );
  const slower = expectedEffect(
    problem(
      "change_point",
      { measure: "latency", since: 0, before: 400, after: 1_200, excessMs: 3_600_000 },
      { subjectKey: "x|latency" },
    ),
    null,
  );
  assert.deepEqual(
    [slower.waste!.ms, slower.waste!.calls, slower.target!.unit],
    [3_600_000, 0, "ms"],
  );
  // No target (a row stored before it was read): the most it can save, if it ends the issue.
  const old = expectedEffect(problem("error_group", {}), WASTE);
  assert.equal(old.target, null);
  assert.equal(
    expectedEffectNote(old, "at most, if the change ends the issue"),
    "at most, if the change ends the issue",
  );
});

test("a step-first fix says what it would add if the step were run before every call, not only where it is needed", () => {
  const detour = problem(
    "recovery_path",
    {
      siblings: "edit_brief",
      stepFirstCalls: 635,
      stepFirstRate: 0.011,
      withoutStepCalls: 156,
      withoutStepRate: 0.2885,
      afterFailureShare: 0.27,
      detourCalls: 44,
    },
    { toolIds: ["update", "ToolSearch", "edit_brief"] },
  );
  const effect = expectedEffect(detour, { ...WASTE, calls: 44, failedCalls: 0 });
  assert.deepEqual(effect.adds, {
    calls: 111,
    note: "Run before every call of update and not only the ones that need it, edit_brief would add up to 111 calls.",
  });
  // Its target is the failures of the calls made without the step, down to the rate with it.
  assert.equal(
    targetText(effect.target!),
    "Share of update's calls failing when made without edit_brief first: from 29% to 1.1%",
  );
  assert.equal(
    expectedEffect(
      problem(
        "error_group",
        { toolCalls: 400, toolFailures: 40 },
        {
          error: {
            key: "k",
            template: "Field is required",
            errorClass: "validation",
            noDetail: false,
          },
        },
      ),
      WASTE,
    ).adds,
    undefined,
  );
});
