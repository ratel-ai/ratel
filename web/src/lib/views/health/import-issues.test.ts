import assert from "node:assert/strict";
import { test } from "node:test";
import type { ImportSummary } from "@/lib/contracts/imported-runs";
import { importIssues } from "@/lib/views/health/import-issues";

function summary(over: Partial<ImportSummary>): ImportSummary {
  return {
    id: "imp-1",
    source: "langfuse",
    status: "completed",
    label: "Production",
    windowDays: 30,
    itemsRead: 500,
    runsImported: 480,
    truncated: false,
    failure: null,
    failureDetail: null,
    startedAt: "2026-11-20T10:00:00.000Z",
    finishedAt: "2026-11-20T10:20:00.000Z",
    relay: false,
    ...over,
  };
}

const LABELS = { langfuse: "Langfuse" };

test("a failed import makes one issue with the days it was to read", () => {
  const [issue, ...rest] = importIssues(
    [summary({ status: "failed", failure: "auth", runsImported: 0 })],
    LABELS,
  );
  assert.equal(rest.length, 0);
  assert.equal(issue?.importId, "imp-1");
  assert.equal(issue?.status, "failed");
  assert.deepEqual(issue?.window, {
    since: "2026-10-21T10:00:00.000Z",
    until: "2026-11-20T10:00:00.000Z",
  });
  assert.equal(
    issue?.claim,
    "The Langfuse import of Oct 21 to Nov 20, 2026 failed. Agent health is missing the runs of those days.",
  );
  assert.match(issue?.fix ?? "", /^Run the import again/);
});

test("a held import (stopped, waiting on our team) makes one issue too", () => {
  const [issue] = importIssues(
    [summary({ status: "received", failure: "interrupted", runsImported: 120 })],
    LABELS,
  );
  assert.equal(issue?.status, "received");
  assert.match(
    issue?.claim ?? "",
    /^The Langfuse import of Oct 21 to Nov 20, 2026 stopped before it finished\./,
  );
  assert.match(issue?.fix ?? "", /saved/);
});

test("the issue goes away when a later import of the same source succeeds", () => {
  const failed = summary({ id: "imp-1", status: "failed", startedAt: "2026-11-20T10:00:00.000Z" });
  const later = summary({
    id: "imp-2",
    status: "completed",
    startedAt: "2026-11-21T10:00:00.000Z",
  });
  assert.deepEqual(importIssues([failed, later], LABELS), []);
  // An earlier success does not clear a later failure, and a running import does not yet.
  const earlier = summary({
    id: "imp-0",
    status: "completed",
    startedAt: "2026-11-19T10:00:00.000Z",
  });
  const running = summary({
    id: "imp-3",
    status: "running",
    startedAt: "2026-11-22T10:00:00.000Z",
  });
  assert.deepEqual(
    importIssues([earlier, failed, running], LABELS).map((issue) => issue.importId),
    ["imp-1"],
  );
  // Another source's success says nothing about this one.
  const other = summary({
    id: "imp-9",
    source: "langsmith",
    startedAt: "2026-11-23T10:00:00.000Z",
  });
  assert.deepEqual(
    importIssues([failed, other], LABELS).map((issue) => issue.importId),
    ["imp-1"],
  );
});

test("no imports, or imports that could not be read, make no issue", () => {
  assert.deepEqual(importIssues([], LABELS), []);
  assert.deepEqual(importIssues(null, LABELS), []);
});
