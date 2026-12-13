import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { getDb } from "@/lib/platform/db/client";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { contentKey } from "./domain";
import { CARD_CHANGED, type CardStore, createDrizzleCardStore, type FindingInput } from "./store";

const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER_PROJECT = "33333333-3333-4333-8333-333333333333";
const THREAD = "44444444-4444-4444-8444-444444444444";
const OTHER_THREAD = "55555555-5555-4555-8555-555555555555";

let client: PGlite;
let store: CardStore;

const limits = { dailyCap: 3, minSeverity: "low" as const, dayStart: new Date(0) };

const finding = (over: Partial<FindingInput> = {}): FindingInput => ({
  projectId: PROJECT,
  organizationId: ORG,
  threadId: THREAD,
  runJobId: null,
  kind: "proposal",
  severity: "medium",
  title: "Add a scorer for refunds",
  summary: "Refund answers are not scored.",
  evidence: [{ label: "Refund traces this week", value: "42" }],
  action: { operationId: "change_scorer", params: { name: "refunds" } },
  ...over,
});

before(async () => {
  client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values
      ('${PROJECT}', '${ORG}', 'Agent', 'agent'),
      ('${OTHER_PROJECT}', '${ORG}', 'Other', 'other');
    insert into agent_threads (id, project_id, organization_id, title) values
      ('${THREAD}', '${PROJECT}', '${ORG}', 'Scorers'),
      ('${OTHER_THREAD}', '${OTHER_PROJECT}', '${ORG}', 'Other');
  `);
  store = createDrizzleCardStore(drizzle(client) as unknown as ReturnType<typeof getDb>);
});

beforeEach(async () => {
  await client.exec("delete from agent_cards");
});

after(async () => {
  await client.close();
});

test("a finding opens a card in its thread with its content and action", async () => {
  const result = await store.recordFinding(
    finding({ visual: [{ type: "traces", traceIds: ["t1"] }] }),
    limits,
  );
  assert.equal(result.outcome, "created");
  assert.ok(result.outcome === "created");
  const card = await store.getCard(PROJECT, result.card.id);
  assert.equal(card?.status, "open");
  assert.equal(card?.threadId, THREAD);
  assert.deepEqual(card?.action, { operationId: "change_scorer", params: { name: "refunds" } });
  assert.deepEqual(card?.visual, [{ type: "traces", traceIds: ["t1"] }]);
  assert.equal(await store.getCard(OTHER_PROJECT, result.card.id), null);
});

test("a finding with the dedupe key of an open card updates that card", async () => {
  const first = await store.recordFinding(finding({ dedupeKey: "scorer:refunds" }), limits);
  const second = await store.recordFinding(
    finding({ dedupeKey: "scorer:refunds", summary: "Still not scored.", severity: "high" }),
    limits,
  );
  assert.equal(second.outcome, "updated");
  assert.ok(first.outcome === "created" && second.outcome === "updated");
  assert.equal(second.card.id, first.card.id);
  assert.equal(second.card.summary, "Still not scored.");
  assert.equal(second.card.severity, "high");
  assert.equal(second.card.findings, 2);
  assert.equal((await store.listCards(PROJECT, { limit: 10, viewer: "ana" })).length, 1);
});

test("accept with what the member read: a card changed since then is refused and stays open", async () => {
  const first = await store.recordFinding(finding({ dedupeKey: "read" }), limits);
  assert.ok(first.outcome === "created");
  const read = contentKey(first.card);
  await store.recordFinding(
    finding({ dedupeKey: "read", summary: "Rewritten meanwhile." }),
    limits,
  );
  const actor = { by: "ana", name: "Ana", via: "ui" as const, at: new Date() };
  const stale = await store.resolve(PROJECT, first.card.id, {
    type: "accept",
    ...actor,
    seen: read,
  });
  assert.deepEqual(stale, { ok: false, reason: "not_applicable", message: CARD_CHANGED });
  assert.equal((await store.getCard(PROJECT, first.card.id))?.status, "open");

  const now = (await store.getCard(PROJECT, first.card.id)) as NonNullable<
    Awaited<ReturnType<CardStore["getCard"]>>
  >;
  const fresh = await store.resolve(PROJECT, first.card.id, {
    type: "accept",
    ...actor,
    seen: contentKey(now),
  });
  assert.equal(fresh.ok, true);
});

test("a card that is applying is left as it is; a resolved one no longer dedupes", async () => {
  const first = await store.recordFinding(finding({ dedupeKey: "k" }), limits);
  assert.ok(first.outcome === "created");
  await client.exec(`update agent_cards set status = 'applying' where id = '${first.card.id}'`);
  const applying = await store.recordFinding(finding({ dedupeKey: "k", summary: "new" }), limits);
  assert.equal(applying.outcome, "unchanged");
  assert.equal(
    (await store.getCard(PROJECT, first.card.id))?.summary,
    "Refund answers are not scored.",
  );

  await client.exec(`update agent_cards set status = 'resolved' where id = '${first.card.id}'`);
  const fresh = await store.recordFinding(finding({ dedupeKey: "k" }), limits);
  assert.equal(fresh.outcome, "created");
});

test("a member's private answers do not use up the routines' daily cap", async () => {
  for (let i = 0; i < 5; i += 1) {
    const asked = await store.recordFinding(finding({ privateTo: "user_ana" }), {
      ...limits,
      dailyCap: Number.MAX_SAFE_INTEGER,
    });
    assert.equal(asked.outcome, "created");
  }
  assert.equal((await store.recordFinding(finding(), limits)).outcome, "created");
});

test("the project's daily cap and minimum severity refuse a new card", async () => {
  for (let i = 0; i < 3; i += 1) {
    assert.equal((await store.recordFinding(finding(), limits)).outcome, "created");
  }
  const capped = await store.recordFinding(finding(), limits);
  assert.equal(capped.outcome === "refused" && capped.reason, "daily_cap");
  const low = await store.recordFinding(finding({ severity: "info" }), { ...limits, dailyCap: 10 });
  assert.equal(low.outcome === "refused" && low.reason, "below_min_severity");

  const other = await store.recordFinding(
    finding({ projectId: OTHER_PROJECT, threadId: OTHER_THREAD }),
    limits,
  );
  assert.equal(other.outcome, "created", "the cap is per project");
  const tomorrow = await store.recordFinding(finding(), {
    ...limits,
    dayStart: new Date(Date.now() + 60_000),
  });
  assert.equal(tomorrow.outcome, "created", "the cap counts the day's cards only");
});

test("two findings with one key at once make one card", async () => {
  const results = await Promise.all([
    store.recordFinding(finding({ dedupeKey: "race" }), limits),
    store.recordFinding(finding({ dedupeKey: "race" }), limits),
  ]);
  assert.deepEqual(results.map((r) => r.outcome).sort(), ["created", "updated"]);
});

test("links: context for and supersedes, inside the project only; a superseded card closes", async () => {
  const target = await store.recordFinding(finding(), limits);
  const old = await store.recordFinding(
    finding({ kind: "notification", action: undefined }),
    limits,
  );
  const foreign = await store.recordFinding(
    finding({ projectId: OTHER_PROJECT, threadId: OTHER_THREAD }),
    { ...limits, dailyCap: 10 },
  );
  assert.ok(
    target.outcome === "created" && old.outcome === "created" && foreign.outcome === "created",
  );
  const context = await store.recordFinding(
    finding({
      kind: "notification",
      action: undefined,
      contextFor: [target.card.id, foreign.card.id],
      supersedes: [old.card.id],
    }),
    { ...limits, dailyCap: 10 },
  );
  assert.ok(context.outcome === "created");
  const links = await store.listLinks([context.card.id]);
  assert.deepEqual(
    links.map((link) => `${link.kind}:${link.toCardId}`).sort(),
    [`context_for:${target.card.id}`, `supersedes:${old.card.id}`].sort(),
  );
  assert.equal((await store.getCard(PROJECT, old.card.id))?.status, "superseded");
  assert.deepEqual(
    (await store.listCards(PROJECT, { statuses: ["open"], limit: 10, viewer: "ana" }))
      .map((c) => c.id)
      .sort(),
    [target.card.id, context.card.id].sort(),
  );
});

test("a card's origin is the member's message or the routine run before it, the later one", async () => {
  await client.exec(`
    delete from agent_messages; delete from agent_routine_runs; delete from agent_routines;
    insert into agent_routines (id, project_id, organization_id, name, instructions, kind, origin, budget_usd, triggers)
      values ('66666666-6666-4666-8666-666666666666', '${PROJECT}', '${ORG}', 'Watch errors', 'x', 'triggered', 'member', 1, '[{"source":"alerts","type":"alert.fired"}]');
    insert into agent_routine_runs (routine_id, project_id, trigger, run_key, job_id, thread_id, created_at)
      values ('66666666-6666-4666-8666-666666666666', '${PROJECT}', 'event', 'event:0:2026-11-30T10:00:00.000Z',
        gen_random_uuid(), '${OTHER_THREAD}', now() - interval '1 hour');
    insert into agent_messages (thread_id, project_id, author, author_name, parts, created_at) values
      ('${THREAD}', '${PROJECT}', 'human', 'Ada', '[{"type":"text","text":"Score refunds"}]', now() - interval '1 minute'),
      ('${THREAD}', '${PROJECT}', 'agent', null, '[{"type":"text","text":"On it"}]', now() - interval '30 seconds');
  `);
  const asked = await store.recordFinding(finding(), limits);
  const routine = await store.recordFinding(
    finding({ projectId: OTHER_PROJECT, threadId: OTHER_THREAD, dedupeKey: "routine" }),
    limits,
  );
  assert.ok(asked.outcome === "created" && routine.outcome === "created");
  const origins = await store.origins([asked.card.id, routine.card.id]);
  assert.deepEqual(
    { ...origins.get(asked.card.id), at: undefined },
    { kind: "request", text: "Score refunds", by: "Ada", at: undefined },
  );
  assert.deepEqual(
    { ...origins.get(routine.card.id), at: undefined },
    {
      kind: "routine",
      name: "Watch errors",
      trigger: "event",
      event: "alert.fired",
      at: undefined,
    },
  );
  assert.equal((await store.origins([])).size, 0);
});

test("listCards gives a viewer the shared cards and their own private ones", async () => {
  const shared = await store.recordFinding(finding({ dedupeKey: "s" }), {
    ...limits,
    dailyCap: 10,
  });
  const own = await store.recordFinding(finding({ dedupeKey: "p", privateTo: "ana" }), {
    ...limits,
    dailyCap: 10,
  });
  assert.ok(shared.outcome === "created" && own.outcome === "created");
  assert.equal(own.card.privateTo, "ana");
  const ids = async (viewer: string) =>
    (await store.listCards(PROJECT, { limit: 10, viewer })).map((c) => c.id).sort();
  assert.deepEqual(await ids("ana"), [shared.card.id, own.card.id].sort());
  assert.deepEqual(await ids("ben"), [shared.card.id]);
});

test("listCards with no viewer gives only the shared cards", async () => {
  const shared = await store.recordFinding(finding({ dedupeKey: "s" }), limits);
  await store.recordFinding(finding({ dedupeKey: "p", privateTo: "ana" }), limits);
  assert.ok(shared.outcome === "created");
  const cards = await store.listCards(PROJECT, { limit: 10, viewer: null });
  assert.deepEqual(
    cards.map((c) => c.id),
    [shared.card.id],
  );
});

test("expire closes an open card of the project, and refuses one that is not open", async () => {
  const made = await store.recordFinding(finding(), limits);
  assert.ok(made.outcome === "created");
  assert.deepEqual(await store.expire(OTHER_PROJECT, made.card.id), {
    ok: false,
    reason: "not_found",
  });

  const expired = await store.expire(PROJECT, made.card.id);
  assert.ok(expired.ok);
  assert.equal(expired.card.status, "expired");
  assert.equal((await store.getCard(PROJECT, made.card.id))?.status, "expired");

  const again = await store.expire(PROJECT, made.card.id);
  assert.equal(again.ok, false);
  assert.ok(!again.ok && again.reason === "already_resolved");
});

test("a short id finds the cards of the project that the viewer sees, two at most", async () => {
  const made = [];
  for (const over of [{}, { title: "Second" }, { title: "Private", privateTo: "user_ben" }]) {
    const result = await store.recordFinding(finding(over), limits);
    assert.ok(result.outcome === "created");
    made.push(result.card.id);
  }
  const [first, second, hidden] = made as [string, string, string];
  // Random ids do not share a prefix: give two cards one, and the private card another.
  const A = "aaaaaaaa-0000-4000-8000-000000000001";
  const B = "aaaaaaaa-ffff-4fff-bfff-ffffffffffff";
  const C = "bbbbbbbb-0000-4000-8000-000000000001";
  await client.exec(`
    update agent_cards set id = '${A}' where id = '${first}';
    update agent_cards set id = '${B}' where id = '${second}';
    update agent_cards set id = '${C}' where id = '${hidden}';
  `);

  assert.deepEqual((await store.cardIdsByShortId(PROJECT, "aaaaaaaa", "user_ana")).sort(), [A, B]);
  assert.deepEqual(await store.cardIdsByShortId(PROJECT, "bbbbbbbb", "user_ben"), [C]);
  assert.deepEqual(await store.cardIdsByShortId(PROJECT, "bbbbbbbb", "user_ana"), []);
  assert.deepEqual(await store.cardIdsByShortId(OTHER_PROJECT, "aaaaaaaa", "user_ana"), []);
  assert.deepEqual(await store.cardIdsByShortId(PROJECT, "aaaaaaab", "user_ana"), []);
});

test("countDone gives the exact number of cards finished in a window, past any list limit (FCI-41)", async () => {
  const made: string[] = [];
  for (let index = 0; index < 9; index += 1) {
    const result = await store.recordFinding(finding({ dedupeKey: `done-${index}` }), {
      ...limits,
      dailyCap: 20,
    });
    assert.ok(result.outcome === "created");
    made.push(result.card.id);
  }
  const inWindow = "2026-12-10T12:00:00Z";
  const set = (id: string, values: string) =>
    client.exec(`update agent_cards set ${values} where id = '${id}'`);
  // Done in the window: 3 accepted and applied, 1 dismissed, 1 read, 1 failed when applied.
  for (const id of made.slice(0, 3))
    await set(id, `status = 'resolved', outcome = 'accepted', resolved_at = '${inWindow}'`);
  await set(made[3]!, `status = 'resolved', outcome = 'rejected', resolved_at = '${inWindow}'`);
  await set(made[4]!, `status = 'acknowledged', resolved_at = '${inWindow}'`);
  await set(made[5]!, `status = 'failed', outcome = 'accepted', resolved_at = '${inWindow}'`);
  // Not counted: still open, applied before the window, and a private card of another member.
  await set(made[6]!, `status = 'open'`);
  await set(
    made[7]!,
    `status = 'resolved', outcome = 'accepted', resolved_at = '2026-11-01T00:00:00Z'`,
  );
  await set(
    made[8]!,
    `status = 'resolved', outcome = 'accepted', resolved_at = '${inWindow}', private_to = 'ben'`,
  );
  const window = {
    since: new Date("2026-12-06T00:00:00Z"),
    until: new Date("2026-12-13T00:00:00Z"),
  };
  assert.deepEqual(await store.countDone(PROJECT, { ...window, viewer: "ana" }), {
    done: 6,
    applied: 3,
  });
  assert.deepEqual(await store.countDone(PROJECT, { ...window, viewer: "ben" }), {
    done: 7,
    applied: 4,
  });
  assert.deepEqual(await store.countDone(OTHER_PROJECT, { ...window, viewer: "ana" }), {
    done: 0,
    applied: 0,
  });
});
