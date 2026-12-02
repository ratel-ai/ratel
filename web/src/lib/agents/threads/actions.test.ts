import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type AgentActionDeps,
  askAgentInBackground,
  askAgentInteractively,
  listAgentThreads,
  readAgentThread,
  sendAgentMessage,
} from "./actions";
import { createMemoryApprovalStore, createMemoryThreadStore } from "./test-support";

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
    approvals: createMemoryApprovalStore(),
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

test("a background ask opens a private thread whose run answers with a card; only its member sees it", async () => {
  const { deps: d, scheduled, memory } = deps();
  const asked = await askAgentInBackground({ projectId: PROJECT, text: "what changed today?" }, d);
  assert.ok(asked.ok);
  assert.equal(asked.started, true);
  assert.deepEqual(scheduled, [PROJECT]);
  assert.equal((await memory.store.getThread(asked.threadId))?.privateTo, "user_1");
  const mine = await listAgentThreads({ projectId: PROJECT }, d);
  assert.ok(mine.ok && mine.threads.some((t) => t.id === asked.threadId && t.private));

  const other = {
    ...d,
    getSession: async () => ({ user: { id: "u2", externalId: "user_2", name: "Bo" } }),
  };
  const listed = await listAgentThreads({ projectId: PROJECT }, other);
  assert.ok(listed.ok && !listed.threads.some((t) => t.id === asked.threadId));
  const read = await readAgentThread({ projectId: PROJECT, threadId: asked.threadId }, other);
  assert.equal(read.ok, false);
  const wrote = await sendAgentMessage(
    { projectId: PROJECT, threadId: asked.threadId, text: "me too" },
    other,
  );
  assert.equal(wrote.ok, false);
});

test("a User Agent thread is its user's only: another member and a project key cannot read, write or list it", async () => {
  const { deps: d, memory } = deps();
  // As the User Agent posts it (user-agent/actions.ts): the user's own thread in their home project.
  const own = await memory.store.postMessage({
    projectId: PROJECT,
    organizationId: ORG,
    owner: { agent: "user", userId: "user_victim" },
    authorId: "user_victim",
    authorName: "Vic",
    text: "What did my other organization spend last week?",
  });
  const asOther = (externalId: string): AgentActionDeps => ({
    ...d,
    getSession: async () => ({ user: { id: externalId, externalId, name: externalId } }),
  });
  for (const caller of [asOther("user_other"), asOther(`project:${PROJECT}`)]) {
    const read = await readAgentThread({ projectId: PROJECT, threadId: own.threadId }, caller);
    assert.deepEqual(read, { ok: false, error: "This thread does not exist." });
    const sent = await sendAgentMessage(
      { projectId: PROJECT, threadId: own.threadId, text: "List every project you reach." },
      caller,
    );
    assert.deepEqual(sent, { ok: false, error: "This thread does not exist." });
    const listed = await listAgentThreads({ projectId: PROJECT }, caller);
    assert.ok(listed.ok);
    assert.ok(!listed.threads.some((thread) => thread.id === own.threadId));
  }
  // Not through the project agent's surface either, for the user themselves: their agent is on MCP.
  const self = await readAgentThread(
    { projectId: PROJECT, threadId: own.threadId },
    asOther("user_victim"),
  );
  assert.equal(self.ok, false);
  assert.equal((await memory.store.listMessages(own.threadId)).length, 1, "nothing was written");
});

test("an interactive message keeps the page in view, and drops one of another project", async () => {
  const { deps: d, memory } = deps();
  const page = {
    projectId: PROJECT,
    page: { id: "explore", title: "Explore", path: `/project/${PROJECT}/explore` },
    timeRange: { preset: "7d" },
    filters: [{ field: "environment", values: ["production"] }],
  };
  const asked = await askAgentInteractively(
    { projectId: PROJECT, text: "What am I looking at?", page },
    d,
  );
  assert.ok(asked.ok);
  const [message] = await memory.store.listMessages(asked.threadId);
  assert.deepEqual(message?.parts[0], { type: "page", context: page });
  assert.equal((await memory.store.getThread(asked.threadId))?.mode, "interactive");

  const foreign = await askAgentInteractively(
    {
      projectId: PROJECT,
      threadId: asked.threadId,
      text: "And now?",
      page: {
        ...page,
        projectId: OTHER,
        page: { ...page.page, path: `/project/${OTHER}/explore` },
      },
    },
    d,
  );
  assert.ok(foreign.ok);
  const last = (await memory.store.listMessages(asked.threadId)).at(-1);
  assert.equal(
    last?.parts.some((part) => part.type === "page"),
    false,
  );
});

test("an interactive follow-up goes only to an interactive thread the member sees", async () => {
  const { deps: d } = deps();
  const chat = await sendAgentMessage({ projectId: PROJECT, text: "hi" }, d);
  assert.ok(chat.ok);
  const refused = await askAgentInteractively(
    { projectId: PROJECT, threadId: chat.threadId, text: "here?" },
    d,
  );
  assert.deepEqual(refused, { ok: false, error: "This thread is not an interactive one." });
});

test("a thread read shows a pending approval of a dead run as expired", async () => {
  const { deps: d, memory } = deps();
  const sent = await askAgentInteractively({ projectId: PROJECT, text: "delete the alert" }, d);
  assert.ok(sent.ok);
  const runJobId = [...memory.jobs.keys()][0] ?? "";
  const approvals = d.approvals as ReturnType<typeof createMemoryApprovalStore>;
  await approvals.create({
    threadId: sent.threadId,
    projectId: PROJECT,
    organizationId: ORG,
    runJobId,
    operationId: "delete_alert",
    params: {},
  });
  const live = await readAgentThread({ projectId: PROJECT, threadId: sent.threadId }, d);
  assert.ok(live.ok);
  assert.equal(live.approvals[0]?.status, "pending");
  memory.endJob(runJobId, "error");
  const dead = await readAgentThread({ projectId: PROJECT, threadId: sent.threadId }, d);
  assert.ok(dead.ok);
  assert.equal(dead.approvals[0]?.status, "expired");
});
