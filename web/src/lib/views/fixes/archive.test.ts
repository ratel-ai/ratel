import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type ArchiveDeps,
  archiveEventName,
  archiveEventProperties,
  setFixArchived,
  setIssueArchived,
  setIssuesArchived,
} from "./archive";

const ID = "11111111-1111-4111-8111-111111111111";

/** Deps that fail the test if anything is written. */
const untouched = new Proxy({} as ArchiveDeps, {
  get: (_target, name) => () => {
    throw new Error(`${String(name)} was called`);
  },
});

test("ids that are not ids are refused before anything is written", async () => {
  const base = { projectId: ID, by: "u", archived: true };
  for (const result of [
    await setIssueArchived({ ...base, ref: { kind: "session_issue", issueIds: [] } }, untouched),
    await setIssueArchived({ ...base, ref: { kind: "session_issue", issueIds: ["x"] } }, untouched),
    await setIssueArchived({ ...base, ref: { kind: "health_issue", signalId: "x" } }, untouched),
    await setFixArchived({ ...base, ref: { kind: "rewrite", proposalId: "1; drop" } }, untouched),
    await setFixArchived(
      { ...base, ref: { kind: "session_fix", issueIds: Array.from({ length: 21 }, () => ID) } },
      untouched,
    ),
  ])
    assert.equal(result.ok ? null : result.reason, "invalid");
});

test("the four events carry the action, the object's kind, a count and the surface: no free text", () => {
  assert.deepEqual(
    [true, false].flatMap((archived) => [
      archiveEventName("issue", archived),
      archiveEventName("fix", archived),
    ]),
    ["issue_archived", "fix_archived", "issue_restored", "fix_restored"],
  );
  const properties = archiveEventProperties("fix_archived", "drafted_fix", 2, "console");
  assert.deepEqual(properties, {
    object_action: "fix_archived",
    object_kind: "drafted_fix",
    changed: 2,
    surface: "console",
  });
  assert.deepEqual(Object.keys(properties).sort(), [
    "changed",
    "object_action",
    "object_kind",
    "surface",
  ]);
});

test("a row of several issues archives all of them or none: one not an issue refuses before any write", async () => {
  const base = { projectId: ID, by: "u", archived: true };
  const result = await setIssuesArchived(
    {
      ...base,
      refs: [
        { kind: "session_issue", issueKind: "error_group", subjectKey: "get_order|x" },
        { kind: "health_issue", signalId: "x" },
      ],
    },
    untouched,
  );
  assert.equal(result.ok ? null : result.reason, "invalid");
  const none = await setIssuesArchived({ ...base, refs: [] }, untouched);
  assert.equal(none.ok ? null : none.reason, "invalid");
});

test("a row of several issues: a write that fails puts back the ones archived before it", async () => {
  const calls: string[] = [];
  const deps = {
    setSessionIssueArchivedBySubject: async (
      _projectId: string,
      subject: { kind: string; subjectKey: string },
      archived: boolean,
    ) => {
      calls.push(`${archived ? "archive" : "put back"} ${subject.subjectKey}`);
      if (subject.subjectKey === "b|1" && archived) throw new Error("db down");
      return true;
    },
  } as unknown as ArchiveDeps;
  const refs = ["a|1", "b|1", "c|1"].map((subjectKey) => ({
    kind: "session_issue" as const,
    issueKind: "error_group",
    subjectKey,
  }));
  await assert.rejects(
    setIssuesArchived({ projectId: ID, by: "u", archived: true, refs }, deps),
    /db down/,
  );
  assert.deepEqual(calls, ["archive a|1", "archive b|1", "put back a|1"]);
  // All written: one result for the row, its count the sum.
  calls.length = 0;
  const ok = await setIssuesArchived({ projectId: ID, by: "u", archived: false, refs }, deps);
  assert.deepEqual(ok, { ok: true, changed: 3 });
});
