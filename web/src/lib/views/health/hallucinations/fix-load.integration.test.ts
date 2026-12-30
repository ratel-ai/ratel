import assert from "node:assert/strict";
import { test } from "node:test";
import { organizations } from "@/lib/platform/db/test-support";
import { traceHallucinations } from "@/lib/readings/trace-signals/schema";
import {
  PROJECT_ID,
  seedLedger,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";
import { fresh } from "@/lib/readings/trace-signals/signals/test-fixtures";
import { loadFixes } from "@/lib/views/fixes/load";

/** Hallucinations' fixes among the project's fixes: read from the stored findings, only when asked and switched on. */

const BASE = Date.parse("2026-09-01T09:00:00Z");

test("a stored finding becomes a fix of the project, unless the switch is off or nobody asked", async () => {
  const { client, db } = await setupDb();
  await seedLedger(client, db, [
    fresh({ session: "s-1", start: BASE }).invoke("delete_note").end("delete_note"),
  ]);
  const { rows } = await client.query<{ id: string }>(
    "select id from trace_turns where project_id = $1",
    [PROJECT_ID],
  );
  await db.insert(traceHallucinations).values({
    projectId: PROJECT_ID,
    turnId: rows[0]!.id,
    stepOrdinal: 1,
    kind: "tool_action_changed",
    toolId: "delete_note",
    requestedToolId: "read_note",
    evidence: "requested_differs",
    worked: true,
    ruleVersion: 4,
    occurredAt: new Date(BASE),
  });
  const [organization] = await db.select().from(organizations);
  const read = (hallucinations: boolean, on: boolean) =>
    loadFixes({
      projectId: PROJECT_ID,
      organization: organization!,
      now: new Date(BASE + 3_600_000),
      hallucinations,
      deps: { db, hallucinationsEnabled: async () => on },
    });
  const ours = async (asked: boolean, on: boolean) => {
    const model = await read(asked, on);
    assert.ok(!model.failed.includes("hallucination"));
    return model.open.filter((fix) => fix.source === "hallucination").map((fix) => fix.title);
  };
  assert.deepEqual(await ours(true, true), [
    "Return an error for an unknown tool name, never run another tool",
  ]);
  assert.deepEqual(await ours(true, false), []);
  assert.deepEqual(await ours(false, true), []);
});
