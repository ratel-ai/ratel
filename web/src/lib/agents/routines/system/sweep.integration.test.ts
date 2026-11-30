import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { eventsTestDb, PROJECT } from "@/lib/agents/events/test-support";
import type { getDb } from "@/lib/platform/db/client";
import { readSweepDigest, sweepCandidates, sweepTriage } from "./sweep";

const NOW = new Date("2026-11-30T12:00:00Z");
let client: PGlite;
let db: () => ReturnType<typeof getDb>;

/** `count` traces from `hoursAgo`, one a minute, `errors` of them failing, all calling `tool`. */
async function seed(hoursAgo: number, count: number, errors: number, tool = "search_orders") {
  const rows: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const at = new Date(NOW.getTime() - hoursAgo * 3_600_000 + i * 60_000).toISOString();
    rows.push(
      `('${PROJECT}', 't-${hoursAgo}-${tool}-${i}', '${at}', 800, ${i < errors}, 10, 5, 0.01, now(), '{${tool}}')`,
    );
  }
  await client.exec(`
    insert into otel_trace_summaries
      (project_id, trace_id, started_at, duration_ms, has_error, input_tokens, output_tokens, cost_usd, spans_max_received_at, tools)
    values ${rows.join(",")};
  `);
}

before(async () => {
  ({ client, db } = await eventsTestDb());
});

beforeEach(async () => {
  await client.exec("delete from otel_trace_summaries");
});

after(async () => {
  await client.close();
});

test("healthy traces: no candidate, the triage is quiet and makes no card", async () => {
  await seed(30, 40, 0);
  await seed(10, 40, 0);
  const digest = await readSweepDigest(db(), PROJECT, NOW);
  assert.equal(digest.current.traces, 40);
  assert.deepEqual(sweepCandidates(digest), []);
  const triage = sweepTriage(digest);
  assert.match(triage.quiet ?? "", /^All is well in the last 24 hours: 40 traces/);
});

test("an error cluster on one tool: a candidate with its failing traces", async () => {
  await seed(30, 40, 0);
  await seed(10, 40, 0);
  await seed(5, 12, 9, "refund_order");
  const digest = await readSweepDigest(db(), PROJECT, NOW);
  const cluster = digest.clusters.find((c) => c.tool === "refund_order");
  assert.ok(cluster);
  assert.equal(cluster.errors, 9);
  assert.equal(cluster.sampleTraceIds.length, 5);
  const candidates = sweepCandidates(digest);
  assert.ok(
    candidates.some((c) => c.startsWith("Error cluster on the tool refund_order: 9 of 12")),
  );
  const triage = sweepTriage(digest);
  assert.equal(triage.quiet, undefined);
  assert.match(triage.context ?? "", /Candidates/);
});

test("no traces: quiet", async () => {
  const triage = sweepTriage(await readSweepDigest(db(), PROJECT, NOW));
  assert.match(triage.quiet ?? "", /No traces/);
});
