import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { traceTurns } from "@/lib/ledger/schema";
import { loadQuietLastTurns } from "@/lib/readings/trace-signals/outcomes/quiet-sessions-queries";
import { PROJECT_ID, setupDb } from "@/lib/readings/trace-signals/signals/integration-support";

/**
 * The unanswered-question reading reads a run only when it is its session's
 * last, in a session quiet for longer than the session idle time.
 */

const AT = Date.parse("2026-09-01T09:00:00Z");
const QUIET_BEFORE = new Date(AT + 60 * 60_000);

test("only a session's last turn, in a session quiet since the cut, is returned", async () => {
  const { client, db } = await setupDb();
  try {
    const turn = (sessionId: string, startMs: number, receivedMs: number) => ({
      id: randomUUID(),
      projectId: PROJECT_ID,
      sessionId,
      turnKey: `otlp:${randomUUID()}`,
      turnSource: "otlp",
      lane: "otlp",
      status: "closed",
      endedBy: "idle",
      startedAt: new Date(AT + startMs),
      endedAt: new Date(AT + startMs + 1_000),
      lastReceivedAt: new Date(AT + receivedMs),
    });
    // quiet: two turns, the person left after the second. busy: still sending.
    const quietFirst = turn("quiet", 0, 1_000);
    const quietLast = turn("quiet", 60_000, 61_000);
    const busyLast = turn("busy", 0, 2 * 60 * 60_000);
    await db.insert(traceTurns).values([quietFirst, quietLast, busyLast]);

    const found = await loadQuietLastTurns(
      PROJECT_ID,
      [quietFirst.id, quietLast.id, busyLast.id],
      QUIET_BEFORE,
      db,
    );
    assert.deepEqual([...found], [quietLast.id]);
    assert.equal((await loadQuietLastTurns(PROJECT_ID, [], QUIET_BEFORE, db)).size, 0);
  } finally {
    await client.close();
  }
});
