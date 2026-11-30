import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { agentUsage } from "@/lib/agents/schema";
import { jobs } from "@/lib/jobs/schema";
import type { getDb } from "@/lib/platform/db/client";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { AGENT_RUN_JOB, createDrizzleThreadStore, type ThreadStore } from "./store";
import { messageText } from "./types";

const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER_PROJECT = "33333333-3333-4333-8333-333333333333";

let client: PGlite;
let db: ReturnType<typeof getDb>;
let store: ThreadStore;

before(async () => {
  client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values
      ('${PROJECT}', '${ORG}', 'Agent', 'agent'),
      ('${OTHER_PROJECT}', '${ORG}', 'Other', 'other');
  `);
  db = drizzle(client) as unknown as ReturnType<typeof getDb>;
  store = createDrizzleThreadStore(db);
});

after(async () => {
  await client.close();
});

const post = (text: string, threadId?: string, projectId = PROJECT) =>
  store.postMessage({ projectId, organizationId: ORG, threadId, authorId: "user_1", text });

async function jobStatus(id: string, status: string) {
  await db.update(jobs).set({ status }).where(eq(jobs.id, id));
}

test("a posted message opens a thread and enqueues one agent_run job for it", async () => {
  const posted = await post("which traces failed today?");
  assert.ok(posted.runJobId);
  const [job] = await db.select().from(jobs).where(eq(jobs.id, posted.runJobId));
  assert.equal(job?.kind, AGENT_RUN_JOB);
  assert.deepEqual(job?.payload, { threadId: posted.threadId });
  const thread = await store.getThread(posted.threadId);
  assert.equal(thread?.status, "running");
  assert.equal(thread?.title, "which traces failed today?");
});

test("a second message while the run works starts no second run; the run takes both", async () => {
  const first = await post("first");
  assert.ok(first.runJobId);
  await jobStatus(first.runJobId, "running");
  const second = await post("second", first.threadId);
  assert.equal(second.runJobId, null);
  const queued = await db.select().from(jobs).where(eq(jobs.kind, AGENT_RUN_JOB));
  assert.equal(
    queued.filter((j) => (j.payload as { threadId: string }).threadId === first.threadId).length,
    1,
  );

  const taken = await store.takeNewMessages(first.threadId, first.runJobId);
  assert.deepEqual(taken.map(messageText), ["first", "second"]);
  assert.deepEqual(await store.takeNewMessages(first.threadId, first.runJobId), []);
});

test("an idle end is refused while a message waits, and taken then", async () => {
  const posted = await post("question");
  assert.ok(posted.runJobId);
  await jobStatus(posted.runJobId, "running");
  await store.takeNewMessages(posted.threadId, posted.runJobId);
  await post("late follow-up", posted.threadId);
  assert.equal(await store.finishRun(posted.threadId, posted.runJobId, { status: "idle" }), false);
  await store.takeNewMessages(posted.threadId, posted.runJobId);
  assert.equal(await store.finishRun(posted.threadId, posted.runJobId, { status: "idle" }), true);
  assert.equal((await store.getThread(posted.threadId))?.status, "idle");
  assert.ok((await post("next", posted.threadId)).runJobId, "an idle thread starts a new run");
});

test("a run that died shows failed, and a new message restarts it", async () => {
  const posted = await post("question");
  assert.ok(posted.runJobId);
  await jobStatus(posted.runJobId, "error");
  const thread = await store.getThread(posted.threadId);
  assert.equal(thread?.status, "failed");
  const again = await post("again", posted.threadId);
  assert.ok(again.runJobId);
  assert.notEqual(again.runJobId, posted.runJobId);
  assert.equal((await store.getThread(posted.threadId))?.status, "running");
});

test("a thread of another project is not found", async () => {
  const posted = await post("question");
  await assert.rejects(post("hi", posted.threadId, OTHER_PROJECT), /No thread found/);
});

test("usage, trace link, heartbeat and live runs", async () => {
  const posted = await post("question");
  assert.ok(posted.runJobId);
  await store.recordUsage({
    organizationId: ORG,
    projectId: PROJECT,
    userId: "user_1",
    agent: "project",
    threadId: posted.threadId,
    runJobId: posted.runJobId,
    model: "claude-sonnet-5-5",
    inputTokens: 100,
    outputTokens: 20,
    cachedTokens: 0,
    costUsd: 0.0006,
  });
  const rows = await db.select().from(agentUsage).where(eq(agentUsage.threadId, posted.threadId));
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.costUsd, 0.0006);
  await store.setTraceId(posted.threadId, "abc123");
  assert.equal((await store.getThread(posted.threadId))?.traceId, "abc123");
  await store.heartbeat(posted.threadId);
  assert.ok((await store.liveRunJobIds(new Date(Date.now() - 60_000))).includes(posted.runJobId));
  assert.ok(!(await store.liveRunJobIds(new Date(Date.now() + 60_000))).includes(posted.runJobId));
});

test("a private thread is listed only for its member, and its run answers with a card", async () => {
  const shared = await post("shared question");
  const asked = await store.postMessage({
    projectId: PROJECT,
    organizationId: ORG,
    authorId: "user_1",
    text: "what changed today?",
    privateTo: "user_1",
    answerAsCard: true,
  });
  const thread = await store.getThread(asked.threadId);
  assert.equal(thread?.privateTo, "user_1");
  assert.ok(asked.runJobId);
  const [job] = await db.select().from(jobs).where(eq(jobs.id, asked.runJobId));
  assert.deepEqual(job?.payload, { threadId: asked.threadId, answerAsCard: true });
  const mine = (await store.listThreads(PROJECT, 50, "user_1")).map((t) => t.id);
  const theirs = (await store.listThreads(PROJECT, 50, "user_2")).map((t) => t.id);
  assert.ok(mine.includes(asked.threadId) && mine.includes(shared.threadId));
  assert.ok(!theirs.includes(asked.threadId) && theirs.includes(shared.threadId));
  assert.equal((await store.getThread(shared.threadId))?.privateTo, null, "shared by default");
});
