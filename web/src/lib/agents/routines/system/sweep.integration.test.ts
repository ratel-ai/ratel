import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { PROJECT } from "@/lib/agents/events/test-support";
import { seedTraceSummaries } from "@/lib/platform/clickhouse/seed/test-support";
import { testProcessClickHouse } from "@/lib/platform/clickhouse/test-support";
import { readSweepDigest, sweepCandidates, sweepTriage } from "./sweep";

const NOW = new Date("2026-11-30T12:00:00Z");

/** `count` traces from `hoursAgo`, one a minute, `errors` of them failing, all calling `tool`. */
async function seed(hoursAgo: number, count: number, errors: number, tool = "search_orders") {
  const rows = [];
  for (let i = 0; i < count; i += 1) {
    const at = new Date(NOW.getTime() - hoursAgo * 3_600_000 + i * 60_000);
    rows.push({
      projectId: PROJECT,
      traceId: `t-${hoursAgo}-${tool}-${i}`,
      startedAt: at,
      durationMs: 800,
      hasError: i < errors,
      inputTokens: 10,
      outputTokens: 5,
      costUsd: "0.01",
      spansMaxReceivedAt: at,
      tools: [tool],
    });
  }
  await seedTraceSummaries(rows);
}

beforeEach(async () => {
  await testProcessClickHouse()?.client.command({ query: "TRUNCATE TABLE traces" });
});

test("healthy traces: no candidate, the triage is quiet and makes no card", async () => {
  await seed(30, 40, 0);
  await seed(10, 40, 0);
  const digest = await readSweepDigest(PROJECT, NOW);
  assert.equal(digest.current.traces, 40);
  assert.deepEqual(sweepCandidates(digest), []);
  const triage = sweepTriage(digest);
  assert.match(triage.quiet ?? "", /^All is well in the last 24 hours: 40 traces/);
});

test("an error cluster on one tool: a candidate with its failing traces", async () => {
  await seed(30, 40, 0);
  await seed(10, 40, 0);
  await seed(5, 12, 9, "refund_order");
  const digest = await readSweepDigest(PROJECT, NOW);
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
  const triage = sweepTriage(await readSweepDigest(PROJECT, NOW));
  assert.match(triage.quiet ?? "", /No traces/);
});
