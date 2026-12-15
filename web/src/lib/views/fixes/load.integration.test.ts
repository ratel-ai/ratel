import assert from "node:assert/strict";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { upsertRuntimeCatalogEntries } from "@/lib/ingest/runtime-catalog/queries";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import {
  createFreshPGlite,
  createMigratedPGlite,
  organizations,
} from "@/lib/platform/db/test-support";
import { loadFixes } from "./load";
import { fixSeams } from "./seams";
import { findFix } from "./select";

/**
 * Owned (ADR-0004): the tool crafter's drafts and quality's rewrites arrive through `fixSeams`,
 * filled by `craft-drafts.ts` and `quality/fix-rewrites.ts` when `load.ts` loads. The crafter's
 * rows are seeded as upstream seeds them; the rewrite cases live with quality.
 */

const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-10-20T12:00:00.000Z");
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();

type Db = ReturnType<typeof getDb>;

async function setup(open = createMigratedPGlite): Promise<{ client: PGlite; db: Db }> {
  const client = await open();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'Agent', 'agent');
  `);
  const db = drizzle(client, { schema }) as unknown as Db;
  await upsertRuntimeCatalogEntries(
    ["lookup_order", "find_task", "assign_task", "notify"].map((id) => ({
      projectId: PROJECT,
      kind: "tool" as const,
      entryId: id,
      name: id,
      description: `${id} does its job.`,
      searchableDescription: `${id} does its job.`,
      searchableDescriptionOverridden: false,
      tags: [],
      inputSchema: null,
      outputSchema: null,
      contentHash: `h-${id}`,
      firstSeenAt: NOW,
      lastSeenAt: NOW,
    })),
    "events",
    db,
  );
  return { client, db };
}

async function seedSources(client: PGlite): Promise<void> {
  const summary = {
    version: 1,
    coveredFrom: "2026-10-01",
    daily: [{ day: "2026-10-19", turns: 50 }],
    flow: { nodes: [], edges: [] },
    workflows: {
      version: 1,
      turnsWithTools: 60,
      multiToolTurns: 50,
      singleStepTurns: 10,
      assignedTurns: 40,
      truncated: false,
      items: [
        {
          id: "wf_assign",
          fingerprint: "wf_assign",
          coreTools: ["find_task", "assign_task"],
          optionalTools: [],
          helperTools: [],
          entryTool: "find_task",
          typicalOrder: ["find_task", "assign_task"],
          orderStability: 0.9,
          runs: 40,
          share: 0.8,
        },
      ],
    },
  };
  await client.query(
    `insert into trace_signal_runs (id, project_id, trigger, status, window_days, window_start, window_end, summary, finished_at, created_at)
     values ('33333333-3333-4333-8333-333333333333', $1, 'manual', 'completed', 30, $2, $3, $4::jsonb, $3, $3)`,
    [PROJECT, ago(30), NOW.toISOString(), JSON.stringify(summary)],
  );
  await client.query(
    `insert into trace_workflow_labels (project_id, workflow_id, input_hash, name, description) values ($1, 'wf_assign', 'h', 'Hand a task over', '')`,
    [PROJECT],
  );
  // An open issue about lookup_order, and one resolved that must not count.
  await client.query(
    `insert into trace_signals (id, project_id, kind, subject_kind, subject_key, subject, status, severity, impact, n, metrics, evidence, first_seen_at, last_seen_at)
     values
       ('44444444-4444-4444-8444-444444444441', $1, 'magnet', 'tool', 'lookup_order', '{"ids":["lookup_order"],"entryKind":"tool"}', 'open', 0.4, 30, 300,
        '{"route":"rewrite_description","impressions":300,"searches":700,"picks":3,"listShare":0.43,"pickShare":0.01}', '{"totalTurns":120}', $2, $3),
       ('44444444-4444-4444-8444-444444444442', $1, 'magnet', 'tool', 'notify', '{"ids":["notify"],"entryKind":"tool"}', 'resolved', 0.4, 30, 300,
        '{"route":"rewrite_description"}', '{}', $2, $3)`,
    [PROJECT, ago(10), ago(1)],
  );
  // One topic whose turns run lookup_order.
  await client.query(
    `insert into trace_topics (project_id, topic_id, name, input_hash) values ($1, 'topic_orders', 'Order status', 'h'), ($1, 'topic_gone', 'Old', 'h')`,
    [PROJECT],
  );
  await client.query(
    `update trace_topics set retired_at = $2 where project_id = $1 and topic_id = 'topic_gone'`,
    [PROJECT, ago(2)],
  );
  await client.query(
    `insert into trace_turns (id, project_id, session_id, turn_key, turn_source, lane, status, started_at, ended_at, last_received_at)
     values ('99999999-9999-4999-8999-999999999991', $1, 's1', 'k1', 'declared', 'runtime', 'closed', $2, $2, $2)`,
    [PROJECT, ago(3)],
  );
  await client.query(
    `insert into trace_turn_steps (turn_id, project_id, ordinal, kind, event_type, trace_event_id, occurred_at, received_at, target_type, target_id, outcome)
     values ('99999999-9999-4999-8999-999999999991', $1, 1, 'invoke', 'invoke_start', gen_random_uuid(), $2, $2, 'tool', 'lookup_order', 'ok')`,
    [PROJECT, ago(3)],
  );
  await client.query(
    `insert into trace_turn_topics (turn_id, project_id, topic_id, verdict, started_at) values ('99999999-9999-4999-8999-999999999991', $1, 'topic_orders', 'topic', $2)`,
    [PROJECT, ago(3)],
  );
}

/** Drafted changes: one pending merge, one superseded that must not show. */
async function organization(db: Db) {
  const [org] = await db.select().from(organizations).where(eq(organizations.id, ORG));
  assert.ok(org);
  return org;
}

test("a source that cannot be read costs its fixes, never the list", async () => {
  const { client, db } = await setup(createFreshPGlite);
  await seedSources(client);
  await client.exec("drop table trace_signals cascade");
  const model = await loadFixes({
    projectId: PROJECT,
    organization: await organization(db),
    now: NOW,
    deps: { db },
  });
  assert.deepEqual(model.failed, ["issue"]);
  assert.deepEqual(model.open, []);
  await client.close();
});

/** One intent whose 60 turns run find_task then notify, as the topics job stores it, and no skill near it. */
async function seedRewrites(client: PGlite): Promise<void> {
  await client.query(
    `insert into match_quality_runs (id, project_id, experiment_name, trigger, status, window_days, window_start, window_end, created_at)
     values ('77777777-7777-4777-8777-777777777777', $1, 'ratel:search-telemetry', 'manual', 'analyzed', 7, $2, $3, $3)`,
    [PROJECT, ago(7), ago(1)],
  );
  const evidence = {
    misses: 9,
    failures: [
      {
        query: "where is my order",
        ourRank: null,
        ourTop: "find_task",
        baselineTop: null,
        targetSource: "invoked",
      },
    ],
  };
  await client.query(
    `insert into match_quality_proposals (id, run_id, project_id, entry_id, entry_name, status, current_searchable, current_source, proposed_searchable, rationale, evidence, preview, created_at, updated_at)
     values
       ('88888888-8888-4888-8888-888888888881', '77777777-7777-4777-8777-777777777777', $1, 'lookup_order', 'lookup_order', 'pending',
        'Look up an order.', 'runtime', 'Look up an order. Use for order status.', 'Added the words.', $2::jsonb, '{}'::jsonb, $3, $3),
       ('88888888-8888-4888-8888-888888888882', '77777777-7777-4777-8777-777777777777', $1, 'notify', 'notify', 'dismissed',
        'Notify.', 'runtime', 'Notify someone.', 'Added the words.', '{}'::jsonb, '{}'::jsonb, $3, $3)`,
    [PROJECT, JSON.stringify(evidence), ago(1)],
  );
}

test("the override adoption is a read of its own: failing, the rewrites are still listed", async () => {
  const { client, db } = await setup();
  await seedSources(client);
  await seedRewrites(client);
  const load = async () =>
    loadFixes({ projectId: PROJECT, organization: await organization(db), now: NOW, deps: { db } });
  const rewrite = "rewrite:88888888-8888-4888-8888-888888888881";
  const loadOverrideAdoption = fixSeams.loadOverrideAdoption;
  assert.equal(typeof loadOverrideAdoption, "function", "quality filled the seam");
  try {
    // Nothing fetched the overrides yet: unknown, and the rewrite says it may not reach the agent.
    const unknown = await load();
    assert.equal(unknown.overridesAdopted, null);
    assert.ok(findFix(unknown.open, rewrite));

    await client.query(`update projects set overrides_pulled_at = $2 where id = $1`, [
      PROJECT,
      ago(0),
    ]);
    assert.equal((await load()).overridesAdopted, true);

    fixSeams.loadOverrideAdoption = async () => {
      throw new Error("the adoption could not be read");
    };
    const partial = await load();
    assert.deepEqual(partial.failed, [], "the rewrites were read: no source failed");
    assert.equal(partial.rewritesOn, true);
    assert.equal(partial.overridesAdopted, null, "unknown, as when nothing fetched them");
    assert.equal(
      findFix(partial.open, rewrite)?.title,
      "Rewrite lookup_order's searchable description",
    );
  } finally {
    fixSeams.loadOverrideAdoption = loadOverrideAdoption;
    await client.close();
  }
});
