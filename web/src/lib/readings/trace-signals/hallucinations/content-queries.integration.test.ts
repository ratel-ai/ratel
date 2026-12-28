import assert from "node:assert/strict";
import { test } from "node:test";
import { events } from "@/lib/ingest/otlp/schema";
import {
  loadNextContents,
  loadTurnContents,
} from "@/lib/readings/trace-signals/hallucinations/content-queries";
import { computeProjectTraceSignals } from "@/lib/readings/trace-signals/signals/compute-job";
import {
  jobDeps,
  PROJECT_ID,
  seedLedger,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";
import { fresh } from "@/lib/readings/trace-signals/signals/test-fixtures";

/**
 * The content rules over a real database: a captured model call in
 * `events.payload`, its turn in the ledger, and the finding a run writes.
 * Every name, id and date is invented.
 */

const BASE = Date.parse("2026-09-01T09:00:00Z");
const NOW = new Date("2026-09-02T00:00:00Z");
const TRACE = "a".repeat(32);
const NEXT_TRACE = "b".repeat(32);

const ask = { role: "user", content: "Who has the ball on RFI-047?" };
const called = {
  role: "assistant",
  content: [{ type: "tool_call", id: "c1", name: "get_rfi", arguments: { rfi: "RFI-074" } }],
};
const result = { role: "tool", tool_call_id: "c1", content: '{"rfi":"RFI-074","with":"Ann"}' };
const reply = { role: "assistant", content: "RFI-074 is with Ann." };

async function seeded() {
  const { client, db } = await setupDb();
  await seedLedger(client, db, [
    fresh({ session: "s-1", start: BASE, traceId: TRACE }).invoke("get_rfi").end("get_rfi"),
    fresh({ session: "s-1", start: BASE + 3_600_000, traceId: NEXT_TRACE })
      .invoke("get_rfi")
      .end("get_rfi"),
  ]);
  const at = (minutes: number) => new Date(BASE + minutes * 60_000);
  const captured = (traceId: string, occurredAt: Date, messages: unknown[], output: unknown[]) => ({
    projectId: PROJECT_ID,
    traceId,
    occurredAt,
    // Owned: only the two fields the reading takes; ingest writes the whole event.
    payload: { messages, output } as never,
  });
  await db.insert(events).values([
    // Written out of order: the trace's last call is the one that ran last.
    captured(TRACE, at(2), [ask, called, result], [reply]),
    captured(TRACE, at(1), [ask], [called]),
    captured(
      NEXT_TRACE,
      at(61),
      [ask, called, result, reply, { role: "user", content: "I said RFI-047." }],
      [{ role: "assistant", content: "Sorry, RFI-047 is with Bob." }],
    ),
  ]);
  const { rows } = await client.query<{ id: string; event: string }>(
    `select t.id, s.trace_event_id as event from trace_turns t
       join trace_turn_steps s on s.turn_id = t.id and s.ordinal = 1
      where t.project_id = $1 order by t.started_at`,
    [PROJECT_ID],
  );
  return { client, db, rows };
}

test("a turn's conversation is its trace's last model call, and the next turn's is found from it", async () => {
  const { db, rows } = await seeded();
  const [first, second] = rows;
  const contents = await loadTurnContents(
    PROJECT_ID,
    rows.map(({ id, event }) => [id, [event]] as const),
    db,
  );
  assert.equal(contents.size, 2);
  const content = contents.get(first!.id)!;
  assert.equal(content.ask, "Who has the ball on RFI-047?");
  assert.equal(content.reply, "RFI-074 is with Ann.");
  assert.equal(content.calls[0]!.result, '{"rfi":"RFI-074","with":"Ann"}');
  assert.equal(contents.get(second!.id)!.earlierCalls, 1, "the first turn's call is earlier");
  const next = await loadNextContents(PROJECT_ID, [first!.id], db);
  assert.equal(next.get(first!.id)?.reply, "Sorry, RFI-047 is with Bob.");
});

test("a run writes a content finding from the captured conversation, on its call", async () => {
  const { client, db, rows } = await seeded();
  const run = await computeProjectTraceSignals(PROJECT_ID, { trigger: "manual" }, jobDeps(db, NOW));
  assert.equal(run.outcome, "completed");
  const found = await client.query(
    "select turn_id, kind, evidence, tool_id, step_ordinal from trace_hallucinations where kind = 'wrong_reference'",
  );
  assert.deepEqual(found.rows, [
    {
      turn_id: rows[0]!.id,
      kind: "wrong_reference",
      evidence: "near_miss_of_asked",
      tool_id: "get_rfi",
      step_ordinal: 1,
    },
  ]);
});
