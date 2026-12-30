import assert from "node:assert/strict";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { resolveConfig } from "@/config";
import { upsertRuntimeCatalogEntries } from "@/lib/ingest/runtime-catalog/queries";
import { runtimeCatalogEntries } from "@/lib/ingest/runtime-catalog/schema";
import { jobs } from "@/lib/jobs/schema";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { nothingToSimulate } from "@/lib/views/eval-gate/method";
import { draftAbilityFix } from "@/lib/views/fix-drafts/ability-job";
import { draftFixJob } from "@/lib/views/fix-drafts/job";
import {
  DRAFTING_MESSAGE,
  NO_DRAFT_MODEL_MESSAGE,
  resolveFixChange,
} from "@/lib/views/fix-drafts/resolve";
import { coveredAbilities, fixDraftSpendSince, latestFixDraft } from "@/lib/views/fix-drafts/store";
import type { Fix } from "@/lib/views/fixes/types";

/** The draft of a "Build a tool to …" fix: one tool definition, behind the same caps as a rewrite's. */

const PROJECT = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-20T12:00:00Z");
const ON = resolveConfig({ override: { evalGate: { mockModel: true } } });
const NO_KEY = resolveConfig();
const FIX = {
  id: "ability:abc123",
  source: "ability",
  sourceId: "missing_ability:abc123",
  kind: "build",
  title: "Build a tool to book equipment rentals",
  short: "Build a tool to book equipment rentals",
  subject: { tools: [], tasks: [], topics: [] },
  detail: { source: "session", changes: [], caveat: null, figures: [], suggestions: [] },
  issues: [],
} as unknown as Fix;

async function setup() {
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Test', 'test');
    insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'Test', 'test');
  `);
  const db = drizzle(client, { schema }) as unknown as ReturnType<typeof getDb>;
  await upsertRuntimeCatalogEntries(
    [
      {
        projectId: PROJECT,
        kind: "tool",
        entryId: "get_purchase_order",
        name: "get_purchase_order",
        description: "Look up a purchase order.",
        searchableDescription: "Look up a purchase order.",
        searchableDescriptionOverridden: false,
        tags: [],
        inputSchema: null,
        outputSchema: null,
        contentHash: "test",
        firstSeenAt: NOW,
        lastSeenAt: NOW,
      },
    ],
    "events",
    db,
  );
  return db;
}

const deps = (db: ReturnType<typeof getDb>) => ({
  db,
  config: ON,
  environment: "test",
  now: () => NOW,
});

test("the first ask queues one draft; the drafted tool is then the fix's whole change", async () => {
  const db = await setup();
  const before = await resolveFixChange(PROJECT, FIX, { db, config: ON, environment: "test" });
  assert.equal(before.status, "drafting");
  assert.equal(nothingToSimulate("build", before.change), DRAFTING_MESSAGE);
  await resolveFixChange(PROJECT, FIX, { db, config: ON, environment: "test" });
  const queued = await db.select().from(jobs).where(eq(jobs.kind, "draft_fix"));
  assert.equal(queued.length, 1, "one job for the fix while it waits");

  const drafted = await draftAbilityFix(PROJECT, FIX, "user_1", deps(db));
  assert.equal(drafted.status, "ready");
  const draft = await latestFixDraft(PROJECT, FIX.id, db);
  assert.deepEqual(
    draft?.change.replay?.tools.map((tool) => [tool.name, tool.added, tool.replaces]),
    [["book_equipment_rentals", true, []]],
  );
  const after = await resolveFixChange(PROJECT, FIX, { db, config: ON, environment: "test" });
  assert.equal(after.status, "ready");
  assert.equal(nothingToSimulate("build", after.change), null);
  // Asked again, the same draft answers: no second call.
  assert.deepEqual(await draftAbilityFix(PROJECT, FIX, "user_1", deps(db)), {
    status: "ready",
    id: draft?.id,
  });
});

test("with no model nothing is queued, reserved or drafted", async () => {
  const db = await setup();
  const resolved = await resolveFixChange(PROJECT, FIX, {
    db,
    config: NO_KEY,
    environment: "test",
  });
  assert.equal(resolved.status, "unsupported");
  assert.equal(resolved.change.unsupportedReason, NO_DRAFT_MODEL_MESSAGE);
  assert.equal((await db.select().from(jobs)).length, 0);
  assert.deepEqual(await draftAbilityFix(PROJECT, FIX, "user_1", { ...deps(db), config: NO_KEY }), {
    status: "no_model",
  });
  assert.equal(await latestFixDraft(PROJECT, FIX.id, db), null);
});

test("a draft that repeats a tool the agent has is no draft, and its spend still counts", async () => {
  const db = await setup();
  const model = {
    model: "claude-sonnet-5-5",
    async complete() {
      return {
        text: JSON.stringify({ name: "get_purchase_order", description: "Again.", parameters: [] }),
        usage: { inputTokens: 1_000, outputTokens: 100 },
      };
    },
  };
  const drafted = await draftAbilityFix(PROJECT, FIX, "user_1", { ...deps(db), model });
  assert.equal(drafted.status, "failed");
  assert.equal((await latestFixDraft(PROJECT, FIX.id, db))?.status, "failed");
  const spent = await fixDraftSpendSince(PROJECT, new Date(NOW.getTime() - 3_600_000), db);
  assert.ok(spent > 0 && spent < 0.05, `spent ${spent}`);
});

test("the draft job sends a tool to build to its own draft, and leaves other build fixes alone", async () => {
  const db = await setup();
  const loadFix = async () => ({ projectId: PROJECT, fix: FIX });
  const done = await draftFixJob(
    PROJECT,
    { fixId: FIX.id, requestedBy: "user_1" },
    { ...deps(db), loadFix },
  );
  assert.equal(done.status, "ready");
  const other = { ...FIX, id: "intent:x", source: "intent" } as unknown as Fix;
  const left = await draftFixJob(
    PROJECT,
    { fixId: other.id },
    { ...deps(db), loadFix: async () => ({ projectId: PROJECT, fix: other }) },
  );
  assert.equal(left.status, "not_needed");
});

test("a request that a tool already does gets no tool: one the agent has, or one drafted for the same need", async () => {
  const db = await setup();
  const asked: string[] = [];
  const says = (existing: string) => ({
    model: "claude-sonnet-5-5",
    async complete({ user }: { user: string }) {
      asked.push(user);
      return {
        text: JSON.stringify({ existing, name: "", description: "", parameters: [] }),
        usage: { inputTokens: 1_000, outputTokens: 20 },
      };
    },
  });
  const change = async (fix: Fix, existing: string) => {
    const drafted = await draftAbilityFix(PROJECT, fix, "user_1", {
      ...deps(db),
      model: says(existing),
    });
    assert.equal(drafted.status, "ready");
    return resolveFixChange(PROJECT, fix, { db, config: ON, environment: "test" });
  };
  const has = await change({ ...FIX, id: "ability:has" } as Fix, "get_purchase_order");
  assert.equal(has.status, "unsupported");
  assert.match(nothingToSimulate("build", has.change) ?? "", /already has get_purchase_order/);

  await draftAbilityFix(PROJECT, FIX, "user_1", deps(db));
  const twin = { ...FIX, id: "ability:twin", title: "Build a tool to place rental orders" } as Fix;
  const same = await change(twin, "book_equipment_rentals");
  assert.match(asked.at(-1) ?? "", /- book_equipment_rentals:/, "the other draft is listed");
  assert.match(nothingToSimulate("build", same.change) ?? "", /drafted for another request/);
  // Nothing more is queued for it.
  assert.equal((await db.select().from(jobs)).length, 0);
});

test("a request another tool may do is asked again when the tools changed, or when its fix is listed again", async () => {
  const db = await setup();
  let calls = 0;
  const model = {
    model: "claude-sonnet-5-5",
    async complete() {
      calls += 1;
      const first = calls === 1;
      return {
        text: JSON.stringify({
          existing: first ? "get_purchase_order" : "",
          name: first ? "" : "book_equipment_rental",
          description: first ? "" : "Books a rental.",
          parameters: [],
        }),
        usage: { inputTokens: 1_000, outputTokens: 20 },
      };
    },
  };
  await draftAbilityFix(PROJECT, FIX, "user_1", { ...deps(db), model });
  assert.deepEqual([...(await coveredAbilities(PROJECT, db))], [[FIX.id, NOW]]);
  // The same draft answers until the fix is listed again.
  await draftAbilityFix(PROJECT, FIX, "user_1", { ...deps(db), model });
  assert.equal(calls, 1);

  await db.insert(runtimeCatalogEntries).values({
    projectId: PROJECT,
    kind: "tool",
    entryId: "list_yards",
    name: "list_yards",
    description: "Lists the yards.",
    searchableDescription: "Lists the yards.",
    searchableDescriptionOverridden: false,
    tags: [],
    contentHash: "test-2",
    firstSeenAt: NOW,
    lastSeenAt: NOW,
  });
  assert.equal((await coveredAbilities(PROJECT, db)).size, 0, "another tool list: ask again");

  const again = { ...FIX, recheck: true } as Fix;
  const asked = await resolveFixChange(PROJECT, again, { db, config: ON, environment: "test" });
  assert.equal(asked.status, "drafting");
  const later = new Date(NOW.getTime() + 60_000);
  await draftAbilityFix(PROJECT, again, "user_1", { ...deps(db), now: () => later, model });
  assert.equal(calls, 2);
  const ready = await resolveFixChange(PROJECT, again, { db, config: ON, environment: "test" });
  assert.equal(ready.status, "ready");
  assert.equal(ready.change.replay?.tools[0]?.name, "book_equipment_rental");
});
