import assert from "node:assert/strict";
import { test } from "node:test";
import { loadNextTurns } from "@/lib/readings/trace-signals/hallucinations/content-queries";
import {
  PROJECT_ID,
  seedLedger,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";
import { fresh } from "@/lib/readings/trace-signals/signals/test-fixtures";
import { loadFixEvidence } from "@/lib/views/health/hallucinations/fix-evidence";
import type { PageFinding } from "@/lib/views/health/hallucinations/page-model";
import { loadReplyShare } from "@/lib/views/health/hallucinations/page-queries";

/** What the fixes read from the ledger: a turn's calls with how each ended, and nothing where nothing was captured. */

const BASE = Date.parse("2026-09-01T09:00:00Z");

test("a finding's evidence is its turn's calls in order, with how each ended", async () => {
  const { client, db } = await setupDb();
  await seedLedger(client, db, [
    fresh({ session: "s-1", start: BASE })
      .invoke("get_schedule")
      .error("get_schedule")
      .invoke("list_projects")
      .end("list_projects")
      .invoke("get_schedule")
      .end("get_schedule"),
  ]);
  const { rows } = await client.query<{ id: string; session_id: string }>(
    "select id, session_id from trace_turns where project_id = $1",
    [PROJECT_ID],
  );
  const finding = (kind: string): PageFinding => ({
    id: kind,
    turnId: rows[0]!.id,
    sessionId: rows[0]!.session_id,
    stepOrdinal: 1,
    eventId: null,
    kind,
    toolId: "get_schedule",
    requestedToolId: null,
    evidence: "",
    repeats: 1,
    worked: false,
    occurredAt: new Date(BASE),
  });
  const found = await loadFixEvidence(
    PROJECT_ID,
    [finding("unknown_reference"), finding("corrected_by_person")],
    db,
  );
  assert.equal(found.size, 2);
  const evidence = found.get("unknown_reference")!;
  assert.deepEqual(
    evidence.steps.map((step) => [step.tool, step.ok]),
    [
      ["get_schedule", false],
      ["list_projects", true],
      ["get_schedule", true],
    ],
  );
  assert.equal(evidence.content, null);
  assert.equal(found.get("corrected_by_person")!.next, null, "the session has no later turn");
  assert.deepEqual(await loadFixEvidence(PROJECT_ID, [], db), new Map());
});

test("the next turn is the nearest later one of the same conversation; turns with no captured reply are counted as such", async () => {
  const { client, db } = await setupDb();
  const HOUR = 3_600_000;
  await seedLedger(
    client,
    db,
    [0, 1, 2]
      .map((at) =>
        fresh({ session: "s-1", start: BASE + at * HOUR })
          .invoke("get")
          .end("get"),
      )
      .concat(
        fresh({ session: "s-2", start: BASE + HOUR / 2 })
          .invoke("get")
          .end("get"),
      ),
  );
  const { rows } = await client.query<{ id: string; session_id: string }>(
    "select id, session_id from trace_turns where project_id = $1 order by session_id, started_at",
    [PROJECT_ID],
  );
  const ids = rows.map((row) => row.id);
  assert.equal(ids.length, 4);
  const next = await loadNextTurns(PROJECT_ID, ids, db);
  assert.deepEqual(
    ids.map((id) => next.get(id)?.id ?? null),
    [ids[1], ids[2], null, null],
  );
  const window = { from: new Date(BASE - HOUR), to: new Date(BASE + 24 * HOUR) };
  assert.deepEqual(await loadReplyShare(PROJECT_ID, window, db), { turns: 4, withReply: 0 });
  // A turn that only talks has no call to check its reply against: it is not one without a reply.
  await client.query("delete from trace_turn_steps where turn_id = $1", [ids[3]]);
  assert.deepEqual(await loadReplyShare(PROJECT_ID, window, db), { turns: 3, withReply: 0 });
});
