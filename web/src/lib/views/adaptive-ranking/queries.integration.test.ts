import assert from "node:assert/strict";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { BuildableHit, BuildableTraceEvent } from "@/lib/ingest/trace-events/clickhouse-write";
import { seedLogs, seedTraceEvents } from "@/lib/platform/clickhouse/seed/test-support";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import type { IntentGraphDb } from "@/lib/readings/intent-graph/queries";
import {
  firstBoostFromGraphAt,
  listBoostingGraphKeysSince,
  loadBoostSelections,
  loadOutcomesAroundLive,
} from "./queries";

const ORGANIZATION_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const SOURCE = "billing-agent";

/**
 * A fresh Postgres with the project. The trace data goes to the test process's ClickHouse, which
 * the tests of this file share: a test that seeds it passes its own project id.
 */
async function setup(projectId = PROJECT_ID): Promise<{ client: PGlite; db: IntentGraphDb }> {
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORGANIZATION_ID}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug)
    values ('${projectId}', '${ORGANIZATION_ID}', 'Agent', 'agent');
  `);
  return { client, db: drizzle(client, { schema }) as unknown as IntentGraphDb };
}

test("loadBoostSelections reads the graph's own experiment, oldest first, with both arms and the invoked tool", async () => {
  const { db } = await setup();
  let n = 0;
  const log = async (row: {
    experiment: string;
    eventName: string;
    at: string;
    selectionId: string;
    arm?: string;
    role?: string;
    attrs: Record<string, unknown>;
  }) => {
    n += 1;
    await seedLogs([
      {
        id: `cccccccc-cccc-4ccc-8ccc-${String(n).padStart(12, "0")}`,
        projectId: PROJECT_ID,
        occurredAt: new Date(row.at),
        eventName: row.eventName,
        severityNumber: 9,
        experimentName: row.experiment,
        experimentArm: row.arm ?? null,
        experimentRole: row.role ?? null,
        experimentSelectionId: row.selectionId,
        experimentAttrs: row.attrs,
        attributes: {},
      },
    ]);
  };
  const now = new Date();
  const at = (secondsAgo: number) => new Date(now.getTime() - secondsAgo * 1000).toISOString();
  const seed = async (
    experiment: string,
    id: string,
    secondsAgo: number,
    baseline: string[],
    adaptive: string[],
    invoked: string,
  ) => {
    await log({
      experiment,
      eventName: "ratel.experiment.comparison",
      at: at(secondsAgo),
      selectionId: id,
      arm: "adaptive",
      role: "shadow",
      attrs: {
        "ratel.experiment.served.arm": "baseline",
        "ratel.experiment.shadow.arm": "adaptive",
        "ratel.experiment.agreement.k": 5,
      },
    });
    await log({
      experiment,
      eventName: "ratel.experiment.results",
      at: at(secondsAgo),
      selectionId: id,
      arm: "baseline",
      role: "serving",
      attrs: { "ratel.experiment.result_ids": baseline },
    });
    await log({
      experiment,
      eventName: "ratel.experiment.results",
      at: at(secondsAgo),
      selectionId: id,
      arm: "adaptive",
      role: "shadow",
      attrs: { "ratel.experiment.result_ids": adaptive },
    });
    await log({
      experiment,
      eventName: "ratel.experiment.invocation",
      at: at(secondsAgo),
      selectionId: id,
      attrs: {
        "ratel.experiment.invocation.attributed": true,
        "ratel.experiment.invocation.tool_id": invoked,
        "ratel.experiment.effective_arm": "baseline",
      },
    });
  };
  await seed(`adaptive-ranking:${SOURCE}`, "s-newer", 10, ["a", "b"], ["b", "a"], "b");
  await seed(`adaptive-ranking:${SOURCE}`, "s-older", 20, ["a", "b"], ["a", "b"], "a");
  await seed("adaptive-ranking:other-source", "s-other", 5, ["z"], ["z"], "z");
  // An offline turn: the reference arm served alone, so there is a selection,
  // its results and the invocation, but no comparison.
  const experiment = `adaptive-ranking:${SOURCE}`;
  await log({
    experiment,
    eventName: "ratel.experiment.selection",
    at: at(30),
    selectionId: "s-offline",
    arm: "baseline",
    role: "serving",
    attrs: {},
  });
  await log({
    experiment,
    eventName: "ratel.experiment.results",
    at: at(30),
    selectionId: "s-offline",
    arm: "baseline",
    role: "serving",
    attrs: { "ratel.experiment.result_ids": ["c", "a"] },
  });
  await log({
    experiment,
    eventName: "ratel.experiment.invocation",
    at: at(30),
    selectionId: "s-offline",
    attrs: {
      "ratel.experiment.invocation.attributed": true,
      "ratel.experiment.invocation.tool_id": "a",
      "ratel.experiment.effective_arm": "baseline",
    },
  });
  // A compared turn also has a selection record; it must not be counted twice.
  await log({
    experiment,
    eventName: "ratel.experiment.selection",
    at: at(10),
    selectionId: "s-newer",
    arm: "baseline",
    role: "serving",
    attrs: {},
  });

  const { selections, diagnostics } = await loadBoostSelections(PROJECT_ID, SOURCE, now, db);
  assert.deepEqual(
    selections.map((s) => s.selectionId),
    ["s-offline", "s-older", "s-newer"],
    "oldest first, this graph only, served-only turns merged in",
  );
  assert.deepEqual(
    selections[2]?.arms.map((a) => [a.arm, a.role, [...a.resultIds]]),
    [
      ["baseline", "serving", ["a", "b"]],
      ["adaptive", "shadow", ["b", "a"]],
    ],
  );
  assert.equal(selections[2]?.invokedToolId, "b");
  assert.deepEqual(
    selections[0]?.arms.map((a) => [a.arm, a.role, [...a.resultIds]]),
    [["baseline", "serving", ["c", "a"]]],
    "the offline turn carries its one arm",
  );
  assert.equal(selections[0]?.invokedToolId, "a");
  assert.equal(diagnostics.selectionCount, 3);
  assert.equal(diagnostics.invokedToolKey, "ratel.experiment.invocation.tool_id");
  assert.deepEqual((await loadBoostSelections(PROJECT_ID, "nothing-ran", now, db)).selections, []);
});

test("outcomes before and after live: Recall@5 on the served list, for the graph's own source", async () => {
  const project = "11111111-1111-4111-8111-000000000002";
  await setup(project);
  const liveAt = new Date("2026-09-20T12:00:00Z");
  let n = 0;
  const events: (BuildableTraceEvent & { hits: BuildableHit[] })[] = [];
  const event = (
    type: string,
    source: string,
    turn: string,
    at: Date,
    toolId: string | null = null,
  ) => {
    n += 1;
    const id = `eeeeeeee-eeee-4eee-8eee-${String(n).padStart(12, "0")}`;
    events.push({
      id,
      projectId: project,
      type,
      ingestSource: "runtime",
      sourceId: source,
      sessionId: "s",
      turnId: turn,
      toolId,
      clientEventId: `oe-${n}`,
      occurredAt: at,
      receivedAt: at,
      payload: {},
      hits: [],
    });
    return id;
  };
  const hit = (eventId: string, target: string, rank = 0) =>
    events
      .find((row) => row.id === eventId)
      ?.hits.push({ rank, targetType: "tool", targetId: target });
  const at = (hoursFromLive: number, seconds = 0) =>
    new Date(liveAt.getTime() + hoursFromLive * 3_600_000 + seconds * 1_000);

  // Before: turn b1 searched twice and used the tool its last search ranked fifth.
  hit(event("search", "billing-agent", "b1", at(-5)), "docker_build");
  const second = event("search", "billing-agent", "b1", at(-5, 1));
  hit(second, "docker_build");
  hit(second, "send_email", 1);
  hit(second, "gh_run_list", 4);
  event("invoke_start", "billing-agent", "b1", at(-5, 2), "gh_run_list");
  event("invoke_error", "billing-agent", "b1", at(-5, 3), "gh_run_list");
  // After: turn a1 searched once and used the first result.
  hit(event("search", "billing-agent", "a1", at(2)), "gh_run_list");
  event("invoke_start", "billing-agent", "a1", at(2, 1), "gh_run_list");
  // Another runtime's traffic does not count for this source's graph.
  hit(event("search", "support-agent", "x1", at(2)), "send_email");
  event("invoke_start", "support-agent", "x1", at(2, 1), "docker_build");
  // A tool call before any search in its turn has no served list: not a turn, not confirmed.
  event("invoke_start", "billing-agent", "a2", at(3), "docker_build");
  // A search and its tool call in the same millisecond pair up: searches go first within an instant.
  hit(event("search", "billing-agent", "a3", at(4)), "send_email", 2);
  event("invoke_start", "billing-agent", "a3", at(4), "send_email");

  await seedTraceEvents(events);

  const own = await loadOutcomesAroundLive(project, "cloud/billing-agent", liveAt, 14, at(48));
  assert.deepEqual(own.before, { turns: 1, recallAt5: 1 });
  assert.deepEqual(own.after, { turns: 2, recallAt5: 1 });

  // The merged graph reads every runtime.
  const merged = await loadOutcomesAroundLive(project, "cloud", liveAt, 14, at(48));
  assert.deepEqual(merged.after, { turns: 3, recallAt5: 2 / 3 });

  // Nothing in the window: counts are zero and the shares are unknown, not zero.
  const empty = await loadOutcomesAroundLive(project, "cloud/nobody", liveAt, 14, at(48));
  assert.deepEqual(empty.after, { turns: 0, recallAt5: null });
});

test("a graph counts as boosting only when a runtime on it reported a matched boost", async () => {
  const project = "11111111-1111-4111-8111-000000000003";
  const { client, db } = await setup(project);
  // Two days ago, not a fixed date: the boost reads only look back over event retention.
  const day = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const at = `${day}T10:00:00Z`;
  await client.query(
    `insert into intent_graph_runtime_status (project_id, source_id, status, reason, rev, graph_key, learn, observed_at)
     values ($1, 'billing-agent', 'active', 'enabled', 5, 'cloud/billing-agent', false, $2)`,
    [project, at],
  );
  const boost = (id: number, intent: string | null) =>
    seedTraceEvents([
      {
        id: `ffffffff-ffff-4fff-8fff-${String(id).padStart(12, "0")}`,
        projectId: project,
        type: "usage_boost",
        ingestSource: "runtime",
        sourceId: "billing-agent",
        sessionId: "s",
        clientEventId: `b-${id}`,
        occurredAt: new Date(at),
        receivedAt: new Date(at),
        payload: { intent },
      },
    ]);
  const since = new Date(`${day}T00:00:00Z`);

  // The runtime reports a boost event per search even when no query group matched.
  await boost(1, null);
  assert.deepEqual([...(await listBoostingGraphKeysSince(project, since, db))], []);
  assert.equal(await firstBoostFromGraphAt(project, "cloud/billing-agent", db), null);

  await boost(2, "intent_3");
  assert.deepEqual(
    [...(await listBoostingGraphKeysSince(project, since, db))],
    ["cloud/billing-agent"],
  );
  assert.equal(
    (await firstBoostFromGraphAt(project, "cloud/billing-agent", db))?.toISOString(),
    new Date(at).toISOString(),
  );
});

test("a boost is credited to the graph the runtime was on at the time, so moving to another graph does not move its online start back", async () => {
  const project = "11111111-1111-4111-8111-000000000004";
  const { client, db } = await setup(project);
  const t = (minute: number) => new Date(Date.UTC(2026, 8, 30, 10, minute)).toISOString();
  let n = 0;
  const event = (type: string, at: string, payload: Record<string, unknown>) => {
    n += 1;
    return seedTraceEvents([
      {
        id: `ffffffff-ffff-4fff-8fff-${String(n).padStart(12, "0")}`,
        projectId: project,
        type,
        ingestSource: "runtime",
        sourceId: "billing-agent",
        sessionId: "s",
        clientEventId: `e-${n}`,
        occurredAt: new Date(at),
        receivedAt: new Date(at),
        payload,
      },
    ]);
  };
  // On graph A from :00, boosting at :05; moved to graph B at :10, boosting from it at :15.
  await event("usage_ranking_status", t(0), {
    status: "active",
    reason: "enabled",
    graph_key: "cloud/a",
  });
  await event("usage_boost", t(5), { intent: "i1" });
  await event("usage_ranking_status", t(10), {
    status: "active",
    reason: "enabled",
    graph_key: "cloud/b",
  });
  await event("usage_boost", t(15), { intent: "i2" });
  await client.query(
    `insert into intent_graph_runtime_status (project_id, source_id, status, reason, rev, graph_key, learn, observed_at)
     values ($1, 'billing-agent', 'active', 'enabled', 5, 'cloud/b', false, $2)`,
    [project, t(10)],
  );
  const now = new Date(t(20));

  assert.equal(
    (await firstBoostFromGraphAt(project, "cloud/b", db, now))?.toISOString(),
    t(15),
    "B's first boost is the one after the switch",
  );
  assert.equal(
    await firstBoostFromGraphAt(project, "cloud/a", db, now),
    null,
    "no runtime is on A now",
  );
  assert.deepEqual(
    [...(await listBoostingGraphKeysSince(project, new Date(t(0)), db))],
    ["cloud/b"],
  );
  assert.deepEqual(
    [...(await listBoostingGraphKeysSince(project, new Date(t(16)), db))],
    [],
    "nothing since :16",
  );
  // A boost older than event retention is not the start of anything the page can show.
  assert.equal(
    await firstBoostFromGraphAt(project, "cloud/b", db, new Date("2026-11-30T00:00:00Z")),
    null,
  );
});
