import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { CLICKHOUSE_SKIP, testProcessClickHouse } from "@/lib/platform/clickhouse/test-support";
import { createEvalsDb, PROJECT_ID } from "@/lib/views/evals/tests/support";
import { sandboxes, sandboxRuns, sandboxVersions } from "@/lib/views/sandboxes/schema";
import { traceScorers } from "@/lib/views/scorers/schema";
import { readLiveScores, type TrackPlan } from "../track";

/** The live scores of a shipped candidate, from the test process's ClickHouse. */

const SHIPPED = new Date("2026-12-10T00:00:00Z");
const DAY = 86_400_000;
const at = (days: number) => new Date(SHIPPED.getTime() + days * DAY);
const chTime = (date: Date) => date.toISOString().replace("T", " ").replace("Z", "");
const PLAN: TrackPlan = {
  arm: "playbook",
  before: { from: at(-7), to: SHIPPED },
  after: { from: SHIPPED, to: at(7) },
  prompt: null,
};

test("the scorers with results on both sides count, by run, and by prompt version for a prompt", {
  skip: CLICKHOUSE_SKIP,
}, async () => {
  const ch = testProcessClickHouse();
  assert.ok(ch);
  const { db } = await createEvalsDb();
  const [resolved, polite, fresh, edited] = [1, 2, 3, 4].map(() => randomUUID());
  assert.ok(resolved && polite && fresh && edited);
  await db.insert(traceScorers).values(
    [resolved, polite, fresh, edited].map((id) => ({
      id,
      projectId: PROJECT_ID,
      name: id === resolved ? "Resolved" : "Other",
      kind: "check",
      config: { path: "duration_ms", op: "lte", value: 1 },
      createdBy: "u",
      updatedBy: "u",
      updatedAt: id === edited ? at(1) : at(-30),
    })),
  );
  const scores: object[] = [];
  const spans: object[] = [];
  const run = (
    trace: string,
    days: number,
    results: Record<string, boolean | null>,
    attributes: Record<string, string> = {},
  ) => {
    const started = chTime(at(days));
    spans.push({
      project_id: PROJECT_ID,
      trace_id: trace,
      span_id: trace,
      parent_span_id: null,
      name: "agent.run",
      started_at: started,
      ended_at: started,
      duration_ms: 1,
      status_code: 1,
      attributes,
      agent_key: null,
    });
    for (const [scorer, passed] of Object.entries(results)) {
      scores.push({
        project_id: PROJECT_ID,
        trace_started_at: started,
        scorer_id: scorer,
        trace_id: trace,
        value: 1,
        passed,
        confidence: null,
        scored_at: started,
        version: 1,
      });
    }
  };
  const sdk = (version: number) => ({
    "ratel.prompt.name": "support",
    "ratel.prompt.version": String(version),
  });
  const matched = {
    "ratel.prompt.inferred_name": "support",
    "ratel.prompt.inferred_version": "4",
  };
  run("too-old", -8, { [resolved]: true });
  run("b1", -2, { [resolved]: true, [polite]: false }, sdk(3));
  run("b2", -1, { [resolved]: true, [polite]: true, [edited]: true }, sdk(3));
  run("b3", -1, { [resolved]: false }, sdk(2));
  run("a1", 0, { [resolved]: true, [polite]: true, [fresh]: false, [edited]: false }, sdk(4));
  run("a2", 2, { [resolved]: false, [polite]: true, [edited]: true }, matched);
  // Another prompt, and a numeric result with no pass or fail.
  run("a3", 3, { [resolved]: true, [polite]: null }, { ...sdk(4), "ratel.prompt.name": "billing" });
  run("too-late", 7, { [resolved]: true }, sdk(4));
  // A run of a sandbox is Ratel's own test.
  run("test-run", 1, { [resolved]: true, [polite]: true }, sdk(4));
  const [sandbox] = await db
    .insert(sandboxes)
    .values({ projectId: PROJECT_ID, name: "support-demo" })
    .returning();
  const [version] = await db
    .insert(sandboxVersions)
    .values({
      projectId: PROJECT_ID,
      sandboxId: sandbox.id,
      status: "ready",
      config: {},
      bundleSha256: "d",
      bundleBytes: 1,
    })
    .returning();
  await db.insert(sandboxRuns).values({
    projectId: PROJECT_ID,
    versionId: version.id,
    runInput: {},
    traceId: "test-run",
    tokenHash: randomUUID(),
    timeoutS: 60,
    requestedBy: "eval_trial:1",
    createdAt: at(1),
  });
  await ch.client.insert({ table: "spans", format: "JSONEachRow", values: spans });
  await ch.client.insert({ table: "scores", format: "JSONEachRow", values: scores });

  const read = (plan: TrackPlan) => readLiveScores(PROJECT_ID, plan, { db, client: ch.client });
  const counts = ({ before, after }: Awaited<ReturnType<typeof read>>["total"]) => [
    [before.passed, before.runs],
    [after.passed, after.runs],
  ];
  const all = await read(PLAN);
  // b1 fails on one of its two scorers. The new and the edited scorer have no result from before.
  assert.deepEqual(counts(all.total), [
    [1, 3],
    [2, 3],
  ]);
  assert.deepEqual(all.scorers.map(({ id }) => id).sort(), [resolved, polite].sort());
  const one = all.scorers.find(({ name }) => name === "Resolved");
  assert.ok(one);
  assert.deepEqual(counts(one), [
    [2, 3],
    [2, 3],
  ]);
  const byVersion = await read({ ...PLAN, prompt: { name: "support", before: 3, after: 4 } });
  assert.deepEqual(counts(byVersion.total), [
    [1, 2],
    [1, 2],
  ]);
  const noBefore = await read({ ...PLAN, before: { from: at(-20), to: at(-19) } });
  assert.deepEqual([noBefore.total.after.runs, noBefore.afterAny], [0, 3]);
});
