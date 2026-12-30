import assert from "node:assert/strict";
import { test } from "node:test";
import { mapMessages } from "@/lib/ingest/otlp/content";
import { events } from "@/lib/ingest/otlp/schema";
import {
  batchesOf,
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
  const stopped = loadTurnContents(
    PROJECT_ID,
    [[first!.id, [first!.event]]],
    db,
    AbortSignal.abort(new Error("too late")),
  );
  await assert.rejects(stopped, /too late/);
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

/** A model call as ingest stores it: through the real mapper, the system prompt beside the messages. */
function stored(tool: string, args: Record<string, string>, response: string, answer: string) {
  const text = (role: string, content: string) => ({ role, parts: [{ type: "text", content }] });
  const mapped = mapMessages(
    [
      text("system", "You work on project PRJ-2041."),
      text("user", "Any open issues on our project?"),
      { role: "assistant", parts: [{ type: "tool_call", id: "c1", name: tool, arguments: args }] },
      { role: "tool", parts: [{ type: "tool_call_response", id: "c1", response }] },
    ],
    [text("assistant", answer)],
  );
  assert.equal(mapped.system, "You work on project PRJ-2041.");
  return {
    system: mapped.system,
    messages: mapped.messages.slice(0, mapped.inputCount),
    output: mapped.messages.slice(mapped.inputCount),
  };
}

test("an id of the system prompt is the agent's to use, one nobody gave is not", async () => {
  const { client, db } = await setupDb();
  const issues = JSON.stringify([
    { id: "ISS-11", project_id: "PRJ-2050" },
    { id: "ISS-12", project_id: "PRJ-2051" },
  ]);
  const listed = (answer: string) => stored("list_issues", { scope: "mine" }, issues, answer);
  const missing = (id: string) =>
    stored("get_project", { project_id: id }, `Project ${id} not found`, "I could not open it.");
  const payloads = [
    listed("Those are on other projects. Nothing is open on PRJ-2041."),
    listed("Those are on other projects. Nothing is open on PRJ-2077."),
    missing("PRJ-2041"),
    missing("PRJ-2077"),
  ];
  const traces = payloads.map((_, i) => String(i + 1).repeat(32));
  const start = (i: number) => BASE + i * 60_000;
  await seedLedger(
    client,
    db,
    traces.map((traceId, i) => {
      const turn = fresh({ session: `s-${i}`, start: start(i), traceId });
      return i < 2
        ? turn.invoke("list_issues").end("list_issues")
        : turn.invoke("get_project").error("get_project");
    }),
  );
  await db.insert(events).values(
    payloads.map((payload, i) => ({
      projectId: PROJECT_ID,
      traceId: traces[i]!,
      occurredAt: new Date(start(i) + 1000),
      payload: payload as never,
    })),
  );
  await computeProjectTraceSignals(PROJECT_ID, { trigger: "manual" }, jobDeps(db, NOW));
  const found = await client.query(
    `select h.evidence, t.session_id from trace_hallucinations h
       join trace_turns t on t.id = h.turn_id order by t.started_at`,
  );
  assert.deepEqual(
    found.rows.map((row) => (row as { evidence: string }).evidence),
    ["id_not_returned"],
  );
});

test("model calls are read in order, a batch at a time, a large one alone", () => {
  const sizes = (most: number, ...calls: number[]) =>
    batchesOf(
      calls.map((size) => ({ size })),
      most,
    ).map((batch) => batch.map(({ size }) => size));
  assert.deepEqual(sizes(10, 4, 5, 3, 20, 1, 1), [[4, 5], [3], [20], [1, 1]]);
  assert.deepEqual(sizes(10), []);
});
