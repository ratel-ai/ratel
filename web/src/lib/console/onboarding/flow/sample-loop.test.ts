import assert from "node:assert/strict";
import { test } from "node:test";
import { beatAfter, type SampleFixSource, sampleFinding, sampleFix } from "./sample-loop";

const TOOL = "track_material_delivery";

test("the finding states the failed calls with their share, and what they were", () => {
  assert.deepEqual(sampleFinding({ tool: TOOL, calls: 80, failures: 18, timeouts: 12 }), {
    tool: TOOL,
    claim: "18 of 80 calls failed in 30 days (23%)",
    detail: "12 timed out after 30 s, 6 got an error back.",
  });
});

test("the finding says only what the spans tell", () => {
  assert.equal(
    sampleFinding({ tool: TOOL, calls: 10, failures: 4, timeouts: 4 })?.detail,
    "4 timed out after 30 s.",
  );
  assert.equal(
    sampleFinding({ tool: TOOL, calls: 10, failures: 4, timeouts: 0 })?.detail,
    "4 got an error back.",
  );
});

test("a tool that did not fail is no finding", () => {
  assert.equal(sampleFinding({ tool: TOOL, calls: 80, failures: 0, timeouts: 0 }), null);
  assert.equal(sampleFinding({ tool: TOOL, calls: 0, failures: 0, timeouts: 0 }), null);
});

function fix(over: Partial<SampleFixSource> & { tools?: string[] }): SampleFixSource {
  const { tools = [TOOL], ...rest } = over;
  return {
    id: "issue:1",
    title: `Make ${TOOL} fail with a clear message`,
    why: "The agent retries it in 21% of the runs.",
    subject: { tools: tools.map((label) => ({ label })) },
    issues: [{}],
    evidence: { label: "Solid" },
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
    why: "The agent retries it in 21% of the runs.",
    evidence: "Solid",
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
