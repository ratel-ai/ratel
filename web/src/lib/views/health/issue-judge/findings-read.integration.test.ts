import assert from "node:assert/strict";
import { test } from "node:test";
import { buildProblemsDemo } from "@/lib/console/seed/problems-demo";
import { insertProblemsDemo } from "@/lib/console/seed/problems-demo-store";
import { PROJECT_ID, setupDb } from "@/lib/readings/trace-signals/signals/integration-support";
import { readProblemsPage } from "../session-issues/page-load";
import { DEFAULT_PROBLEMS_QUERY, type ProblemsQuery } from "../session-issues/paths";
import { sessionIssueFindings } from "./schema";
import { readIssueFindings } from "./store";

/**
 * The page's read of the issue judge's findings (RC-2068): with `sessionIssueJudge` off no finding
 * is read and no row carries one; on, the listed issues' findings come in one query, and only a
 * finding whose cause passed its check is shown.
 */

const ANCHOR_MS = Date.UTC(2026, 10, 9, 12);
const NOW = new Date(ANCHOR_MS);
const QUERY: ProblemsQuery = { ...DEFAULT_PROBLEMS_QUERY, days: 30 };
const COUNTS = { withAnswered: 20, withYes: 17, withoutAnswered: 20, withoutYes: 2 };

test("findings are read only with the switch on, in one query, and only a checked one shows", async () => {
  const { client, db } = await setupDb();
  await insertProblemsDemo(client, PROJECT_ID, buildProblemsDemo({ anchorMs: ANCHOR_MS }).events);
  const before = await readProblemsPage(db, { projectId: PROJECT_ID, query: QUERY, now: NOW });
  assert.equal(before.state, "ready");
  const rows = before.state === "ready" ? before.list.rows : [];
  assert.ok(rows.length >= 2);
  const [proven, unproven] = rows;
  const finding = (kind: string, subjectKey: string, tier: string) => ({
    projectId: PROJECT_ID,
    issueKind: kind,
    subjectKey,
    factsHash: "h",
    verdict: "real",
    problem: "MODEL-WRITTEN problem",
    cause: "MODEL-WRITTEN cause",
    checkQuestion: "Was it so?",
    fix: { what: "MODEL-WRITTEN fix", steps: [] },
    model: "fake",
    tier,
    checkCounts: tier === "supported" ? COUNTS : null,
    judgedAt: NOW,
  });
  await db
    .insert(sessionIssueFindings)
    .values([
      finding(proven!.kind, proven!.subjectKey, "supported"),
      finding(unproven!.kind, unproven!.subjectKey, "hypothesis"),
    ]);

  const read = await readIssueFindings(PROJECT_ID, [proven!.id, unproven!.id, "nothing:here"], db);
  assert.deepEqual([...read.keys()].sort(), [proven!.id, unproven!.id].sort());
  assert.equal(read.get(proven!.id)?.showCause, true);
  assert.equal(read.get(unproven!.id)?.showCause, false);
  assert.equal((await readIssueFindings(PROJECT_ID, [], db)).size, 0);

  const off = await readProblemsPage(db, { projectId: PROJECT_ID, query: QUERY, now: NOW });
  assert.doesNotMatch(JSON.stringify(off), /MODEL-WRITTEN/);

  const on = await readProblemsPage(db, {
    projectId: PROJECT_ID,
    query: QUERY,
    now: NOW,
    findings: true,
  });
  const listed = on.state === "ready" ? on.list.rows : [];
  assert.deepEqual(listed.find((row) => row.id === proven!.id)?.finding, {
    problem: "MODEL-WRITTEN problem",
    cause: "MODEL-WRITTEN cause",
    counts: COUNTS,
    fix: { what: "MODEL-WRITTEN fix", steps: [] },
  });
  assert.equal(listed.find((row) => row.id === unproven!.id)?.finding, undefined);
  await client.close();
});
