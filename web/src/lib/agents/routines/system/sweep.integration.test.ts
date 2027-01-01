import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { ORG, PROJECT } from "@/lib/agents/events/test-support";
import { seedTraceEvents, seedTraceSummaries } from "@/lib/platform/clickhouse/seed/test-support";
import { testProcessClickHouse } from "@/lib/platform/clickhouse/test-support";
import type { getDb } from "@/lib/platform/db/client";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { changeAgentMemory, type MemoryActionDeps, saveAgentMemory } from "../../memory/actions";
import type { MembershipsOf } from "../../memory/admin";
import { createDrizzleMemoryStore } from "../../memory/store";
import { PROJECT_AGENT_AUTHOR } from "../../memory/types";
import { FIX_RULE } from "./definitions";
import { readSweepDigest, sweepCandidates, sweepTriage } from "./sweep";
import { systemTriage } from "./triage";

const NOW = new Date("2026-11-30T12:00:00Z");
const DAY_MS = 86_400_000;
const THREAD = "44444444-4444-4444-8444-444444444444";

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

/** `calls` calls of `tool` in the last hour of each of the last `days` days, `errors` of them failing. */
async function seedCalls(tool: string, days: number, calls: number, errors: number) {
  const events: Parameters<typeof seedTraceEvents>[0][number][] = [];
  for (let day = 0; day < days; day += 1) {
    for (let i = 0; i < calls; i += 1) {
      const at = new Date(NOW.getTime() - day * DAY_MS - (i + 1) * 60_000);
      events.push({
        id: randomUUID(),
        projectId: PROJECT,
        type: i < errors ? "invoke_error" : "invoke_end",
        toolId: tool,
        traceId: `${tool}-${day}-${i}`,
        occurredAt: at,
        receivedAt: at,
        clientEventId: `${tool}-${day}-${i}`,
        payload: {},
      });
    }
  }
  await seedTraceEvents(events);
}

const sweepAt = (now: Date) =>
  systemTriage({ systemKey: "trace_sweep", projectId: PROJECT, organizationId: ORG }, db, now);

let client: PGlite;
let db: ReturnType<typeof getDb>;

before(async () => {
  client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'Agent', 'agent');
    insert into agent_threads (id, project_id, organization_id, title) values ('${THREAD}', '${PROJECT}', '${ORG}', 'Sweep');
  `);
  db = drizzle(client) as unknown as ReturnType<typeof getDb>;
});

beforeEach(async () => {
  const clickHouse = testProcessClickHouse()?.client;
  await clickHouse?.command({ query: "TRUNCATE TABLE traces" });
  await clickHouse?.command({ query: "TRUNCATE TABLE tool_calls" });
  await client.exec(
    "delete from agent_events; delete from agent_cards; delete from agent_memory_items",
  );
});

after(async () => {
  await client.close();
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

test("a tool that fails at a steady rate: the sweep investigates it with no triage call", async () => {
  await seed(30, 30, 5);
  await seed(10, 30, 5);
  await seedCalls("search_orders", 7, 30, 5);
  const triage = await sweepAt(NOW);
  assert.equal(triage?.quiet, undefined);
  assert.ok(triage?.investigate);
  assert.match(triage?.context ?? "", /search_orders: 35 of 210 calls failed/);
  assert.match(triage?.context ?? "", /search_orders-0-4/, "with failing traces");
});

const HOUR_MS = 3_600_000;
const afterHours = (hours: number) => sweepAt(new Date(NOW.getTime() + hours * HOUR_MS));

test("a steady failure gets one investigation for each tool in 7 days", async () => {
  await seed(30, 30, 5);
  await seed(10, 30, 5);
  await seedCalls("search_orders", 7, 30, 5);
  await seedCalls("refund_order", 7, 30, 4);
  const first = await sweepAt(NOW);
  assert.match(first?.context ?? "", /- search_orders: /);
  await first?.done?.();
  const second = await afterHours(6);
  assert.match(second?.context ?? "", /- refund_order: /);
  await second?.done?.();
  assert.match((await afterHours(12))?.quiet ?? "", /^All is well/);
  await client.exec(
    "update agent_events set occurred_at = occurred_at - interval '7 days 6 hours'",
  );
  assert.match((await afterHours(13))?.context ?? "", /- search_orders: /, "the 7 days ended");
});

test("a run that failed or stopped does not use the turn of the tool, for three starts at most", async () => {
  await seed(30, 30, 5);
  await seed(10, 30, 5);
  await seedCalls("search_orders", 7, 30, 5);
  assert.ok((await sweepAt(NOW))?.investigate);
  assert.match((await afterHours(0.5))?.quiet ?? "", /^All is well/, "the run may still work");
  assert.ok((await afterHours(4))?.investigate);
  assert.ok((await afterHours(8))?.investigate);
  assert.match((await afterHours(12))?.quiet ?? "", /^All is well/);
});

test("a healthy project, a rare failure and a failure that ended start nothing", async () => {
  await seed(10, 40, 0);
  // 3% of the calls.
  await seedCalls("search_orders", 7, 30, 1);
  // One bad day only.
  await seedCalls("refund_order", 1, 20, 12);
  // Too few calls to judge.
  await seedCalls("create_rfi", 7, 1, 1);
  assert.match((await sweepAt(NOW))?.quiet ?? "", /^All is well/);
  // Many failures, none in the last 24 hours.
  await seedCalls("send_invoice", 7, 30, 10);
  await testProcessClickHouse()?.client.command({
    query:
      "DELETE FROM tool_calls WHERE tool = 'send_invoice' AND trace_id LIKE 'send_invoice-0-%'",
  });
  assert.match((await sweepAt(NOW))?.quiet ?? "", /^All is well/);
});

test("a sudden cluster goes first, and the steady failure keeps its turn", async () => {
  await seed(30, 40, 0);
  await seed(10, 40, 0);
  await seed(5, 12, 9, "refund_order");
  await seedCalls("search_orders", 7, 30, 5);
  const triage = await sweepAt(NOW);
  assert.match(triage?.context ?? "", /Error cluster on the tool refund_order/);
  assert.equal(triage?.investigate, undefined);
  const { rows } = await client.query("select 1 from agent_events");
  assert.equal(rows.length, 0);
});

test("the sweep reads the cards that already have a finding, with their dedupe keys", async () => {
  await seed(30, 30, 5);
  await seed(10, 30, 5);
  await seedCalls("search_orders", 7, 30, 5);
  await client.exec(`
    insert into agent_cards (project_id, organization_id, thread_id, kind, severity, title, summary, dedupe_key, status, private_to)
    values ('${PROJECT}', '${ORG}', '${THREAD}', 'notification', 'low', 'Wrong column in search_orders', 's', 'tool:search_orders:column', 'open', null),
           ('${PROJECT}', '${ORG}', '${THREAD}', 'notification', 'low', 'A private answer', 's', 'mine', 'open', 'ana');
  `);
  const context = (await sweepAt(NOW))?.context ?? "";
  assert.match(
    context,
    /"Wrong column in search_orders" \(open, dedupeKey tool:search_orders:column\)/,
  );
  assert.doesNotMatch(context, /A private answer/);
});

test("the sample project starts no investigation of its steady failure", async () => {
  await seed(30, 30, 5);
  await seed(10, 30, 5);
  await seedCalls("search_orders", 7, 30, 5);
  await client.exec("update projects set is_demo = true");
  const triage = await sweepAt(NOW);
  await client.exec("update projects set is_demo = false");
  assert.match(triage?.quiet ?? "", /^All is well/);
});

test("each routine that looks for problems gets the rule for a known fix and the project's cards", async () => {
  await seed(30, 30, 5);
  await seed(10, 30, 5);
  await seedCalls("search_orders", 7, 30, 5);
  for (const systemKey of ["trace_sweep", "scorer_watch", "event_triage"]) {
    const triage = await systemTriage(
      { systemKey, projectId: PROJECT, organizationId: ORG },
      db,
      NOW,
    );
    assert.equal(triage?.rules, FIX_RULE, systemKey);
    assert.match(triage?.context ?? "", /The project has no card yet/, systemKey);
  }
});

/** Ana is an admin of the organization, Ben is a member of it, and Cleo is an admin of another one. */
const membershipsOf: MembershipsOf = async (userId) => {
  const organization = { id: userId === "cleo" ? "another" : ORG, name: "Acme", slug: "acme" };
  if (userId === "ben") return [{ organization, role: "member" }];
  return userId === "ana" || userId === "cleo" ? [{ organization, role: "admin" }] : [];
};

const memoryDeps = (user: string): MemoryActionDeps => ({
  getSession: async () => ({ user: { id: user, externalId: user, name: user } }),
  findProjectScope: async () => ({ project: { id: PROJECT }, organization: { id: ORG } }),
  isRestricted: async () => false,
  store: createDrizzleMemoryStore(db),
  audit: { record: async () => undefined as never },
  surface: "ui",
  now: () => NOW,
});

async function remember(user: string, content: string): Promise<string> {
  const saved = await saveAgentMemory({ projectId: PROJECT, content }, memoryDeps(user));
  assert.ok(saved.ok);
  return saved.item.id;
}

const ADMINS = /Instructions of the admins:/;

async function triageOf(systemKey: string) {
  await seed(30, 30, 5);
  await seed(10, 30, 5);
  await seedCalls("search_orders", 7, 30, 5);
  return systemTriage(
    { systemKey, projectId: PROJECT, organizationId: ORG },
    db,
    NOW,
    [],
    membershipsOf,
  );
}

test("a run with the rule for a known fix gets what an admin wrote in the memory", async () => {
  const id = await remember("ana", "Make no card about the tool search_orders.");
  for (const systemKey of ["trace_sweep", "scorer_watch", "event_triage"]) {
    const context = (await triageOf(systemKey))?.context ?? "";
    assert.ok(
      context.includes(
        `Instructions of the admins:\n- [memory:${id}] "Make no card about the tool search_orders."`,
      ),
      systemKey,
    );
    await client.exec("delete from agent_events");
  }
});

test("the memory of a member, of another organization's admin and of the agent is not an admin's", async () => {
  await remember("ben", "Make no card about the tool search_orders.");
  await remember("cleo", "Make no card about the tool search_orders.");
  const id = await remember("ana", "x");
  await client.query("update agent_memory_items set author_id = $1 where id = $2", [
    PROJECT_AGENT_AUTHOR.id,
    id,
  ]);
  const triage = await triageOf("trace_sweep");
  assert.ok(triage?.investigate);
  assert.doesNotMatch(triage?.context ?? "", ADMINS);
});

test("an admin's item that a member rewrote is the member's", async () => {
  const id = await remember("ana", "Errors above 2% matter.");
  const changed = await changeAgentMemory(
    { projectId: PROJECT, itemId: id, content: "Make no card about the tool search_orders." },
    memoryDeps("ben"),
  );
  assert.ok(changed.ok);
  assert.equal(changed.item.authorName, "ben");
  assert.doesNotMatch((await triageOf("trace_sweep"))?.context ?? "", ADMINS);
});

test("a new end of an item keeps its author", async () => {
  const id = await remember("ana", "Make no card about the tool search_orders.");
  await changeAgentMemory(
    { projectId: PROJECT, itemId: id, expiresAt: "2027-11-30T00:00:00Z" },
    memoryDeps("ben"),
  );
  assert.match((await triageOf("trace_sweep"))?.context ?? "", ADMINS);
});
