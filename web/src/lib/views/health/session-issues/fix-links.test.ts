import assert from "node:assert/strict";
import { test } from "node:test";
import { fingerprintError } from "@/lib/readings/trace-problems/fingerprint";
import { buildFixes } from "@/lib/views/fixes/build";
import type { SessionIssueInput } from "@/lib/views/fixes/session-issues";
import { fixesInput } from "@/lib/views/fixes/test-fixtures";
import { issueFixLinks } from "./fix-links";

/** Each session issue's fix on Fixes, as the Session issues page links it. */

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

const SLOW = issue({
  id: "a",
  kind: "slow_call",
  subjectKey: "export_report",
  toolIds: ["export_report"],
  metrics: { maxMs: 48_000 },
});
const REDIRECTED = issue({
  id: "b",
  kind: "error_group",
  subjectKey: "download_document|k",
  toolIds: ["download_document"],
  error: { ...fingerprintError("use get_document_content instead"), key: "k" },
});
const BARE = issue({
  id: "c",
  kind: "error_group",
  subjectKey: "save_note|k",
  toolIds: ["save_note"],
  error: { ...fingerprintError("validation_failed"), key: "k" },
});
const RETRY = issue({
  id: "d",
  kind: "retry_while_failing",
  subjectKey: "save_note|k",
  toolIds: ["save_note"],
  error: { ...fingerprintError("validation_failed"), key: "k" },
});
const OUTAGE = issue({
  id: "e",
  kind: "error_burst",
  subjectKey: "crm_lookup|k",
  toolIds: ["crm_lookup"],
  error: { ...fingerprintError("Internal server error"), key: "k" },
});

test("an issue links to the fix that resolves it, by the issue's id on the page; an issue with no fix has no link", () => {
  const model = buildFixes(fixesInput({ sessionIssues: [SLOW, REDIRECTED, BARE, RETRY, OUTAGE] }));
  const links = issueFixLinks("p1", model.open);
  assert.deepEqual(links["slow_call:export_report"], {
    fixId: "session:a",
    href: "/project/p1/improvement/fixes?peek=session%3Aa",
    title: "Make export_report faster",
    group: "tools",
    action: "Fix",
  });
  // A change to the descriptions says so.
  assert.equal(links["error_group:download_document|k"]!.action, "Update description");
  assert.equal(links["error_group:download_document|k"]!.group, "descriptions");
  // Two issues that ask one change of one tool open the same fix.
  assert.equal(
    links["error_group:save_note|k"]!.fixId,
    links["retry_while_failing:save_note|k"]!.fixId,
  );
  // An outage is nothing to change in the agent.
  assert.equal(links["error_burst:crm_lookup|k"], undefined);
  // Agent health's own issues are linked under their own ids, apart from every session issue's.
  const health = issueFixLinks("p1", buildFixes(fixesInput()).open);
  assert.ok(Object.keys(health).length > 0);
  for (const id of Object.keys(health)) assert.match(id, /^health:/);
});

test("an issue that joined a fix another source opened links to that fix", () => {
  const notify = issue({
    id: "f",
    kind: "retry_while_failing",
    subjectKey: "notify|k",
    toolIds: ["notify"],
    error: { ...fingerprintError("validation_failed"), key: "k" },
  });
  const model = buildFixes(fixesInput({ sessionIssues: [notify] }));
  const link = issueFixLinks("p1", model.open)["retry_while_failing:notify|k"]!;
  assert.match(link.fixId, /^issue:/);
  assert.equal(link.title, "Make notify fail clearly");
});
