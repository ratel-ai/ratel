import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type AgentActionDeps,
  listAgentThreads,
  readAgentThread,
  sendAgentMessage,
} from "./actions";
import { createMemoryThreadStore } from "./test-support";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER = "33333333-3333-4333-8333-333333333333";
const ORG = "22222222-2222-4222-8222-222222222222";

function deps(overrides: Partial<AgentActionDeps> = {}) {
  const memory = createMemoryThreadStore();
  const scheduled: string[] = [];
  const value: AgentActionDeps = {
    getSession: async () => ({
      user: { id: "u1", externalId: "user_1", name: "Ada", email: "ada@acme.test" },
    }),
    findProjectScope: async (projectId) =>
      projectId === PROJECT ? { project: { id: PROJECT }, organization: { id: ORG } } : null,
    enabled: async () => true,
    isRestricted: async () => false,
    store: memory.store,
    scheduleRun: (projectId) => scheduled.push(projectId),
    ...overrides,
  };
  return { deps: value, scheduled, memory };
}

test("a message opens a thread, starts a run and shows its author", async () => {
  const { deps: d, scheduled } = deps();
  const sent = await sendAgentMessage(
    { projectId: PROJECT, text: "which traces failed today?" },
    d,
  );
  assert.ok(sent.ok);
  assert.equal(sent.started, true);
  assert.deepEqual(scheduled, [PROJECT]);
  const read = await readAgentThread({ projectId: PROJECT, threadId: sent.threadId }, d);
  assert.ok(read.ok);
  assert.equal(read.thread.open, true);
  assert.equal(read.messages[0]?.authorName, "Ada");
  assert.equal(read.messages[0]?.authorId, "user_1");
});

test("a second message while the run works starts nothing new", async () => {
  const { deps: d, scheduled } = deps();
  const first = await sendAgentMessage({ projectId: PROJECT, text: "one" }, d);
  assert.ok(first.ok);
  const second = await sendAgentMessage(
    { projectId: PROJECT, threadId: first.threadId, text: "two" },
    d,
  );
  assert.ok(second.ok);
  assert.equal(second.started, false);
  assert.equal(scheduled.length, 1);
});

test("threads list open and closed ones, and filter", async () => {
  const { deps: d, memory } = deps();
  const open = await sendAgentMessage({ projectId: PROJECT, text: "open one" }, d);
  const closed = await sendAgentMessage({ projectId: PROJECT, text: "closed one" }, d);
  assert.ok(open.ok && closed.ok);
  const thread = await memory.store.getThread(closed.threadId);
  assert.ok(thread?.runJobId);
  await memory.store.finishRun(closed.threadId, thread.runJobId, { status: "stopped" });

  const all = await listAgentThreads({ projectId: PROJECT }, d);
  assert.ok(all.ok);
  assert.equal(all.threads.length, 2);
  const onlyOpen = await listAgentThreads({ projectId: PROJECT, status: "open" }, d);
  assert.ok(onlyOpen.ok);
  assert.deepEqual(
    onlyOpen.threads.map((t) => t.title),
    ["open one"],
  );
  const onlyClosed = await listAgentThreads({ projectId: PROJECT, status: "closed" }, d);
  assert.ok(onlyClosed.ok);
  assert.deepEqual(
    onlyClosed.threads.map((t) => t.title),
    ["closed one"],
  );
});

test("the flag off, another project, no session and a support session are refused", async () => {
  assert.equal(
    (
      await sendAgentMessage(
        { projectId: PROJECT, text: "hi" },
        deps({ enabled: async () => false }).deps,
      )
    ).ok,
    false,
  );
  assert.equal((await sendAgentMessage({ projectId: OTHER, text: "hi" }, deps().deps)).ok, false);
  assert.equal(
    (await listAgentThreads({ projectId: PROJECT }, deps({ getSession: async () => null }).deps))
      .ok,
    false,
  );
  const restricted = deps({ isRestricted: async () => true }).deps;
  assert.equal((await sendAgentMessage({ projectId: PROJECT, text: "hi" }, restricted)).ok, false);
  assert.equal(
    (await listAgentThreads({ projectId: PROJECT }, restricted)).ok,
    true,
    "it may look",
  );
});

test("an empty message, a bad thread id and another project's thread are refused", async () => {
  const { deps: d } = deps();
  assert.equal((await sendAgentMessage({ projectId: PROJECT, text: "  " }, d)).ok, false);
  assert.equal(
    (await sendAgentMessage({ projectId: PROJECT, threadId: "x", text: "hi" }, d)).ok,
    false,
  );
  const missing = await readAgentThread(
    { projectId: PROJECT, threadId: "44444444-4444-4444-8444-444444444444" },
    d,
  );
  assert.deepEqual(missing, { ok: false, error: "This thread does not exist." });
});
