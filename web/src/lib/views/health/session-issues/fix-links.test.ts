import assert from "node:assert/strict";
import { test } from "node:test";
import { fingerprintError } from "@/lib/readings/trace-problems/fingerprint";
import { buildFixes } from "@/lib/views/fixes/build";
import type { SessionIssueInput } from "@/lib/views/fixes/session-issues";
import { CHAINED_SESSION_ISSUE, fixesInput } from "@/lib/views/fixes/test-fixtures";
import { issueFixLinks } from "./fix-links";

/** Each session issue's fix on Fixes, as Agent health's issue list links it. */

function issue(
  over: Partial<SessionIssueInput> &
    Pick<SessionIssueInput, "id" | "kind" | "subjectKey" | "toolIds">,
): SessionIssueInput {
  return {
    severity: "medium",
    occurrences: 6,
    calls: 24,
    sessions: 12,
    toolMs: 9_000,
    argsBytes: 0,
    costUsd: null,
    metrics: {},
    windowDays: 30,
    firstSeenAt: 0,
    lastSeenAt: 0,
    ...over,
  };
}

/** Errors the tool hides, a cause that holds: a fix known without the customer's code. */
const HIDDEN_METRICS = {
  tier: "supported",
  hiddenRate: 0.2,
  hiddenCalls: 50,
  retried: 2,
  markedFailures: 30,
  markedRetried: 21,
  projectMarkedFailures: 80,
  projectMarkedRetried: 40,
};
const HIDDEN = issue({
  id: "a",
  kind: "hidden_error",
  subjectKey: "save_note|a",
  toolIds: ["save_note"],
  severity: "high",
  occurrences: 40,
  calls: 40,
  sessions: 30,
  metrics: HIDDEN_METRICS,
});
const HIDDEN_TOO = { ...HIDDEN, id: "b", subjectKey: "save_note|b" };
const OUTAGE = issue({
  id: "e",
  kind: "error_burst",
  subjectKey: "crm_lookup|k",
  toolIds: ["crm_lookup"],
  error: { ...fingerprintError("Internal server error"), key: "k" },
});

test("an issue links to the fix that resolves it, by the issue's id on the page; an issue with no fix has no link", () => {
  const model = buildFixes(fixesInput({ sessionIssues: [HIDDEN, HIDDEN_TOO, OUTAGE] }));
  const links = issueFixLinks("p1", model.open);
  assert.deepEqual(links["hidden_error:save_note|a"], {
    fixId: "session:a",
    href: "/project/p1/improvement/fixes?peek=session%3Aa",
    title: model.open.find((fix) => fix.id === "session:a")!.title,
    group: "tools",
    action: "Fix",
  });
  // Two issues that ask one change of one tool open the same fix.
  assert.equal(links["hidden_error:save_note|b"]!.fixId, "session:a");
  // An outage is nothing to change in the agent.
  assert.equal(links["error_burst:crm_lookup|k"], undefined);
  // Agent health's own issues are linked under their own ids, apart from every session issue's.
  const health = issueFixLinks("p1", buildFixes(fixesInput({ sessionIssues: [] })).open);
  assert.ok(Object.keys(health).length > 0);
  for (const id of Object.keys(health)) assert.match(id, /^health:/);
});

test("an issue that joined a fix another source opened links to that fix", () => {
  const model = buildFixes(fixesInput({ sessionIssues: [CHAINED_SESSION_ISSUE] }));
  const link = issueFixLinks("p1", model.open)[
    `${CHAINED_SESSION_ISSUE.kind}:${CHAINED_SESSION_ISSUE.subjectKey}`
  ]!;
  assert.equal(link.fixId, "craft:c-merge");
  assert.equal(link.title, "Merge find_task and assign_task");
});
