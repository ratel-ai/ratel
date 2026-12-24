import assert from "node:assert/strict";
import { test } from "node:test";
import {
  beatAfter,
  guardRule,
  SAMPLE_BEAT_LABEL,
  SAMPLE_BEATS,
  type SampleFixSource,
  sampleFinding,
  sampleFix,
} from "./sample-loop";

const TOOL = "track_material_delivery";

test("the finding is figures: the share of the tool's calls that failed, and the counts", () => {
  assert.deepEqual(sampleFinding({ tool: TOOL, calls: 80, failures: 18 }), {
    tool: TOOL,
    share: 23,
    failures: 18,
    calls: 80,
  });
});

test("a tool that did not fail is no finding", () => {
  assert.equal(sampleFinding({ tool: TOOL, calls: 80, failures: 0 }), null);
  assert.equal(sampleFinding({ tool: TOOL, calls: 0, failures: 0 }), null);
});

const ALERT = {
  operationId: "change_alert",
  params: {
    action: "create",
    alert: {
      name: "Errors in runs that call track_material_delivery",
      query: { version: 1, kind: "metric", measures: [{ measure: "error_rate" }] },
      operator: "above",
      threshold: 0.15,
      windowMinutes: 60,
    },
  },
};

test("the guard's rule is the alert's measure, side, threshold and window, in a few words", () => {
  assert.equal(guardRule(ALERT), "Error rate above 15% over 1 hour");
  const slow = structuredClone(ALERT);
  slow.params.alert.query.measures = [{ measure: "latency" }];
  slow.params.alert.operator = "below";
  slow.params.alert.threshold = 3000;
  slow.params.alert.windowMinutes = 15;
  assert.equal(guardRule(slow), "Duration below 3000 over 15 minutes");
  const day = structuredClone(ALERT);
  day.params.alert.windowMinutes = 2880;
  assert.equal(guardRule(day), "Error rate above 15% over 2 days");
});

test("a card that makes no alert, or an alert this cannot say, has no rule", () => {
  assert.equal(guardRule(null), null);
  assert.equal(guardRule({ operationId: "change_scorer", params: ALERT.params }), null);
  assert.equal(guardRule({ operationId: "change_alert", params: {} }), null);
  const unknown = structuredClone(ALERT);
  unknown.params.alert.query.measures = [{ measure: "something_new" }];
  assert.equal(guardRule(unknown), null);
  const noWindow = structuredClone(ALERT);
  noWindow.params.alert.windowMinutes = 0;
  assert.equal(guardRule(noWindow), null);
});

function fix(over: Partial<SampleFixSource> & { tools?: string[] }): SampleFixSource {
  const { tools = [TOOL], ...rest } = over;
  return {
    id: "issue:1",
    title: `Make ${TOOL} fail with a clear message`,
    subject: { tools: tools.map((label) => ({ label })) },
    issues: [{}],
    actions: { copy: { label: "Copy prompt", text: "Change the tool so that…" } },
    ...rest,
  };
}

test("the fix is the first one about the tool alone that resolves an issue", () => {
  const found = sampleFix(
    [
      fix({ id: "craft:merge", tools: ["get_purchase_order", TOOL] }),
      fix({ id: "intent:skill", issues: [] }),
      fix({ id: "issue:fail-clearly" }),
    ],
    TOOL,
  );
  assert.deepEqual(found, {
    id: "issue:fail-clearly",
    title: `Make ${TOOL} fail with a clear message`,
    prompt: "Change the tool so that…",
  });
});

test("with no fix that resolves an issue, the first one about the tool stands in", () => {
  assert.equal(sampleFix([fix({ id: "intent:skill", issues: [] })], TOOL)?.id, "intent:skill");
});

test("no fix about the tool, or none with a prompt: the reading is not there yet", () => {
  assert.equal(sampleFix([], TOOL), null);
  assert.equal(sampleFix([fix({ tools: ["other_tool"] })], TOOL), null);
  assert.equal(sampleFix([fix({ actions: { copy: null } })], TOOL), null);
});

test("the beats go finding, fix, guard", () => {
  assert.equal(beatAfter("finding"), "fix");
  assert.equal(beatAfter("fix"), "guard");
  assert.equal(beatAfter("guard"), null);
});

test("the three beats are what Ratel does, one word each", () => {
  assert.deepEqual(
    SAMPLE_BEATS.map((beat) => SAMPLE_BEAT_LABEL[beat]),
    ["Find", "Fix", "Guard"],
  );
});
