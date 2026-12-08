import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeProblems } from "./analyze";
import { benchSession } from "./bench/builder";
import { detectHiddenErrors } from "./detect-result";
import { buildTimelines } from "./timeline";
import type { ProblemEventRow } from "./types";

/**
 * An error hidden in an ok result: the call reported success, its result
 * opens with an error, and the agent went on.
 */

const T0 = Date.UTC(2026, 10, 1);
const HOUR = 3_600_000;

function sessions(
  n: number,
  write: (k: number) => "hidden" | "retried" | "failed" | "fine" | "not_captured",
) {
  const rows: ProblemEventRow[] = [];
  const steps: string[] = [];
  for (let k = 0; k < n; k += 1) {
    const s = benchSession(`s${k}`, T0 + k * HOUR).call("list_items", { result: "ok" });
    const how = write(k);
    if (how === "hidden") {
      s.call("save_item", { result: k % 2 ? "error" : "denied" });
      steps.push(s.lastId);
      s.call("read_item", { result: "ok" });
    } else if (how === "retried") {
      s.call("save_item", { result: "error" }).call("save_item", { result: "ok" });
    } else if (how === "failed") {
      s.call("save_item", { error: "Error: name is required" });
    } else if (how === "not_captured") {
      s.call("save_item");
    } else {
      s.call("save_item", { result: "ok" });
    }
    rows.push(...s.rows);
  }
  return { rows, steps };
}

test("a hidden error the agent went on from is one occurrence, at the call, on its tool", () => {
  const { rows, steps } = sessions(40, (k) => (k < 6 ? "hidden" : k < 9 ? "retried" : "fine"));
  const found = detectHiddenErrors(buildTimelines(rows));
  assert.deepEqual(
    found.instances.map((instance) => instance.eventId),
    steps,
  );
  assert.ok(found.instances.every((instance) => instance.subjectKey === "save_item"));
  const facts = found.facts.get("hidden_error:save_item")!;
  assert.equal(facts.capturedCalls, 40 + 3);
  assert.equal(facts.hiddenCalls, 9);
  assert.equal(facts.retried, 3);
  assert.equal(facts.hiddenRate, Math.round((9 / 43) * 10_000) / 10_000);
  assert.equal(facts.errorClass, "error");
  // No marked failure here: nothing for a fix's proof to stand on.
  assert.equal(facts.markedFailures, 0);
  assert.equal(facts.projectMarkedFailures, 0);
  // Tools with no hidden error get no figures.
  assert.equal(found.facts.get("hidden_error:list_items"), undefined);
});

test("nothing is read from failed calls, uncaptured results, or calls tried again at once", () => {
  const { rows } = sessions(30, (k) => (k < 10 ? "retried" : k < 20 ? "failed" : "not_captured"));
  const found = detectHiddenErrors(buildTimelines(rows));
  assert.equal(found.instances.length, 0);
  assert.equal(found.facts.size, 0);
});

test("a timeline whose rows say nothing of results is built as before", () => {
  const rows = benchSession("s", T0).call("save_item").call("read_item").rows;
  for (const call of buildTimelines(rows)[0]!.calls) {
    assert.equal("resultCaptured" in call, false);
    assert.equal("resultError" in call, false);
  }
});

test("the kind is read only where evidence is required, as an error of its tool", () => {
  const { rows } = sessions(40, (k) => (k < 12 ? "hidden" : "fine"));
  const kinds = (result: ReturnType<typeof analyzeProblems>) => [
    ...result.problems.map((problem) => problem.kind),
    ...(result.minor ?? []).map((minor) => minor.kind),
  ];
  assert.ok(!kinds(analyzeProblems(rows)).includes("hidden_error"));
  const read = analyzeProblems(rows, { requireEvidence: true });
  const issue = read.problems.find((problem) => problem.kind === "hidden_error");
  assert.ok(issue, "shown");
  assert.deepEqual(issue.toolIds, ["save_item"]);
  assert.equal(issue.occurrences, 12);
  assert.equal(issue.severity, "high");
  assert.ok(issue.evidence);
});

test("marked failures are counted with what the agent did next, for the tool and for the project", () => {
  const { rows } = sessions(40, (k) => (k < 6 ? "hidden" : k < 16 ? "failed" : "fine"));
  // Another tool fails and is called again at once.
  for (let k = 0; k < 4; k += 1) {
    rows.push(
      ...benchSession(`other-${k}`, T0 + k * 60_000)
        .call("read_item", { error: "Error: not found" })
        .call("read_item").rows,
    );
  }
  const facts = detectHiddenErrors(buildTimelines(rows)).facts.get("hidden_error:save_item")!;
  assert.equal(facts.markedFailures, 10);
  assert.equal(facts.markedRetried, 0);
  assert.equal(facts.projectMarkedFailures, 14);
  assert.equal(facts.projectMarkedRetried, 4);
});
