import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ARCHIVE_FORBIDDEN_MESSAGE,
  type ArchiveDeps,
  archiveEventName,
  archiveEventProperties,
  setFixArchived,
  setIssueArchived,
} from "./archive";

const ID = "11111111-1111-4111-8111-111111111111";

/** Deps that fail the test if anything is written. */
const untouched = new Proxy({} as ArchiveDeps, {
  get: (_target, name) => () => {
    throw new Error(`${String(name)} was called`);
  },
});

test("with the switch off, every archive and put back is refused before anything is written, and names the flag", async () => {
  const base = { projectId: ID, enabled: false, by: "u" };
  for (const archived of [true, false]) {
    for (const result of [
      await setIssueArchived(
        { ...base, archived, ref: { kind: "session_issue", issueIds: [ID] } },
        untouched,
      ),
      await setIssueArchived(
        { ...base, archived, ref: { kind: "health_issue", signalId: ID } },
        untouched,
      ),
      await setFixArchived(
        { ...base, archived, ref: { kind: "session_fix", issueIds: [ID] } },
        untouched,
      ),
      await setFixArchived(
        { ...base, archived, ref: { kind: "drafted_fix", proposalId: ID } },
        untouched,
      ),
      await setFixArchived(
        { ...base, archived, ref: { kind: "rewrite", proposalId: ID } },
        untouched,
      ),
    ])
      assert.deepEqual(result, {
        ok: false,
        reason: "forbidden",
        message: ARCHIVE_FORBIDDEN_MESSAGE,
      });
  }
  assert.match(ARCHIVE_FORBIDDEN_MESSAGE, /issueArchive/);
});

test("ids that are not ids are refused before anything is written", async () => {
  const base = { projectId: ID, enabled: true, by: "u", archived: true };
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
