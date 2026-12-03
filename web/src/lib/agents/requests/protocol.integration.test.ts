import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { runAgentTurn } from "@/lib/agents/runtime/run";
import { agentRequests } from "@/lib/agents/schema";
import { createDrizzleThreadStore, type ThreadStore } from "@/lib/agents/threads/store";
import { messageText } from "@/lib/agents/threads/types";
import { buildAgentToolset } from "@/lib/agents/tools/toolset";
import type { getDb } from "@/lib/platform/db/client";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { MAX_HOPS, RATE_LIMIT, RATE_WINDOW_MS } from "./guards";
import { askProjectAgent, completeAsks, notifyUser, type RequestDeps } from "./protocol";
import { createDrizzleRequestStore, type RequestStore } from "./store";
import type { RequestSender } from "./types";

const ORG = "22222222-2222-4222-8222-222222222222";
const OTHER_ORG = "44444444-4444-4444-8444-444444444444";
const ORIGIN_PROJECT = "11111111-1111-4111-8111-111111111111";
const TARGET_PROJECT = "33333333-3333-4333-8333-333333333333";
const FOREIGN_PROJECT = "55555555-5555-4555-8555-555555555555";
const PROJECT_ORG: Record<string, string> = {
  [ORIGIN_PROJECT]: ORG,
  [TARGET_PROJECT]: ORG,
  [FOREIGN_PROJECT]: OTHER_ORG,
};
const MEMBERS: Record<string, string[]> = { user_1: [ORG] };

let client: PGlite;
let db: ReturnType<typeof getDb>;
let threads: ThreadStore;
let requests: RequestStore;
let clock: Date;

const user: RequestSender = {
  agent: "user",
  userId: "user_1",
  name: "The agent of Ada",
  organizationIds: [ORG],
};
const projectAgent: RequestSender = {
  agent: "project",
  projectId: ORIGIN_PROJECT,
  organizationId: ORG,
  name: "The agent of Agent",
  actingUserId: null,
};

function deps(): RequestDeps {
  return {
    requests,
    threads,
    projectOrganization: async (projectId) => PROJECT_ORG[projectId] ?? null,
    isMember: async (userId, organizationId) => (MEMBERS[userId] ?? []).includes(organizationId),
    now: () => clock,
  };
}

/** An origin thread: a member's thread of the origin project, as the user agent's stands in. */
async function originThread() {
  const posted = await threads.postMessage({
    projectId: ORIGIN_PROJECT,
    organizationId: ORG,
    authorId: "user_1",
    text: "how is the other project?",
  });
  const thread = await threads.getThread(posted.threadId);
  assert.ok(thread);
  return thread;
}

before(async () => {
  client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values
      ('${ORG}', 'Acme', 'acme'), ('${OTHER_ORG}', 'Other', 'other');
    insert into projects (id, organization_id, name, slug) values
      ('${ORIGIN_PROJECT}', '${ORG}', 'Agent', 'agent'),
      ('${TARGET_PROJECT}', '${ORG}', 'Shop', 'shop'),
      ('${FOREIGN_PROJECT}', '${OTHER_ORG}', 'Foreign', 'foreign');
  `);
  db = drizzle(client) as unknown as ReturnType<typeof getDb>;
  threads = createDrizzleThreadStore(db);
  requests = createDrizzleRequestStore(db);
});

beforeEach(async () => {
  await db.delete(agentRequests);
  clock = new Date("2026-11-30T10:00:00Z");
});

after(async () => {
  await client.close();
});

test("an ask is stored, opens a thread in the project's agent, and shows in its origin thread", async () => {
  const origin = await originThread();
  const result = await askProjectAgent(
    { sender: user, origin, projectId: TARGET_PROJECT, question: "Why did checkout fail?" },
    deps(),
  );
  assert.ok(!("isError" in result));

  const [stored] = await requests.listByOrigin(origin.id);
  assert.equal(stored?.intent, "ask");
  assert.equal(stored?.senderAgent, "user");
  assert.equal(stored?.targetAgent, "project");
  assert.equal(stored?.actingUserId, "user_1");
  assert.equal(stored?.targetThreadId, result.targetThreadId);
  assert.equal(stored?.hop, 1);
  assert.equal(stored?.status, "pending");

  const target = await threads.getThread(result.targetThreadId);
  assert.equal(target?.projectId, TARGET_PROJECT);
  assert.equal(target?.status, "running", "the question starts the project agent's run");
  const [question] = await threads.listMessages(result.targetThreadId);
  assert.equal(question?.author, "request");
  assert.equal(question?.authorName, "The agent of Ada");
  assert.equal(messageText(question ?? { parts: [] }), "Why did checkout fail?");

  const sent = (await threads.listMessages(origin.id)).find((m) =>
    m.parts.some((p) => p.type === "request" && p.direction === "sent"),
  );
  assert.ok(sent, "the origin thread shows the request");
});

test("an ask to a project the acting user cannot access is refused, and nothing is sent", async () => {
  const origin = await originThread();
  const result = await askProjectAgent(
    { sender: user, origin, projectId: FOREIGN_PROJECT, question: "Show me your traces." },
    deps(),
  );
  assert.ok("isError" in result);
  assert.equal(result.error, "no_access");
  assert.equal((await requests.listByOrigin(origin.id)).length, 0);
  assert.equal((await threads.listThreads(FOREIGN_PROJECT, 10, "user_1")).length, 0);
});

test("the project agent's answer goes back to the origin thread and starts the asking agent again", async () => {
  const origin = await originThread();
  await threads.finishRun(origin.id, origin.runJobId ?? "", { status: "idle" });
  const asked = await askProjectAgent(
    { sender: user, origin, projectId: TARGET_PROJECT, question: "Why did checkout fail?" },
    deps(),
  );
  assert.ok(!("isError" in asked));
  const target = await threads.getThread(asked.targetThreadId);
  assert.ok(target?.runJobId);

  // The project agent's run, with a model that answers at once.
  const summary = await runAgentTurn(
    { id: target.runJobId, projectId: TARGET_PROJECT, payload: { threadId: target.id } },
    {
      store: threads,
      model: {
        async step() {
          const text = "Checkout failed on a timeout of the payments tool.";
          return {
            text,
            toolCalls: [],
            responseMessages: [{ role: "assistant", content: text }],
            finished: true,
            usage: { inputTokens: 1, outputTokens: 1, cachedTokens: 0 },
          };
        },
        async decide() {
          return { decision: "queue", usage: { inputTokens: 0, outputTokens: 0, cachedTokens: 0 } };
        },
      },
      toolset: () =>
        buildAgentToolset(
          {
            auth: {
              kind: "project-agent",
              projectId: TARGET_PROJECT,
              organization: { id: ORG, slug: "acme", effectivePlan: "free" },
            },
          },
          { operations: () => [], evalsEnabled: async () => false },
        ),
      models: { cheap: "cheap", strong: "strong" },
      budgetUsd: 1,
      maxSteps: 4,
      price: () => 0,
      track: (_model, call) => call(),
      traceId: () => undefined,
      onFinish: async (thread, outcome) => {
        await completeAsks(thread, outcome, deps());
      },
    },
  );
  assert.equal(summary.status, "idle");

  const [stored] = await requests.listByOrigin(origin.id);
  assert.equal(stored?.status, "answered");
  assert.equal(stored?.answer, "Checkout failed on a timeout of the payments tool.");
  const answer = (await threads.listMessages(origin.id)).at(-1);
  assert.equal(answer?.author, "request");
  assert.equal(
    messageText(answer ?? { parts: [] }),
    "Checkout failed on a timeout of the payments tool.",
  );
  const after = await threads.getThread(origin.id);
  assert.equal(after?.status, "running", "the answer starts the asking agent's run");
});

test("a run that ends without an answer fails the ask, and the origin thread says so", async () => {
  const origin = await originThread();
  const asked = await askProjectAgent(
    { sender: user, origin, projectId: TARGET_PROJECT, question: "Anything wrong?" },
    deps(),
  );
  assert.ok(!("isError" in asked));
  const target = await threads.getThread(asked.targetThreadId);
  assert.ok(target);
  await completeAsks(target, { answer: null, error: "The run stopped." }, deps());
  const [stored] = await requests.listByOrigin(origin.id);
  assert.equal(stored?.status, "failed");
  assert.match(
    messageText((await threads.listMessages(origin.id)).at(-1) ?? { parts: [] }),
    /No answer/,
  );
});

test("the hop limit stops a chain of requests", async () => {
  // A thread that a request of hop MAX_HOPS opened may not send another one.
  let origin = await originThread();
  for (let hop = 1; hop <= MAX_HOPS; hop += 1) {
    const asked = await askProjectAgent(
      { sender: user, origin, projectId: TARGET_PROJECT, question: `hop ${hop}` },
      deps(),
    );
    assert.ok(!("isError" in asked), `hop ${hop} is allowed`);
    const [stored] = (await requests.listByOrigin(origin.id)).slice(-1);
    assert.equal(stored?.hop, hop);
    const next = await threads.getThread(asked.targetThreadId);
    assert.ok(next);
    origin = next;
  }
  const refused = await askProjectAgent(
    { sender: user, origin, projectId: TARGET_PROJECT, question: "one more" },
    deps(),
  );
  assert.ok("isError" in refused);
  assert.equal(refused.error, "hop_limit");
  assert.equal((await requests.listByOrigin(origin.id)).length, 0, "nothing was sent");

  const notify = await notifyUser(
    { sender: projectAgent, origin, userId: "user_1", text: "loop" },
    deps(),
  );
  assert.ok("isError" in notify);
  assert.equal(notify.error, "hop_limit");
});

test("the rate limit stops an agent that sends too many requests, until the window passes", async () => {
  const origin = await originThread();
  for (let n = 0; n < RATE_LIMIT; n += 1) {
    const asked = await askProjectAgent(
      { sender: user, origin, projectId: TARGET_PROJECT, question: `question ${n}` },
      deps(),
    );
    assert.ok(!("isError" in asked));
  }
  const refused = await askProjectAgent(
    { sender: user, origin, projectId: TARGET_PROJECT, question: "one too many" },
    deps(),
  );
  assert.ok("isError" in refused);
  assert.equal(refused.error, "rate_limit");
  assert.equal((await requests.listByOrigin(origin.id)).length, RATE_LIMIT);

  clock = new Date(clock.getTime() + RATE_WINDOW_MS + 1);
  const later = await askProjectAgent(
    { sender: user, origin, projectId: TARGET_PROJECT, question: "later" },
    deps(),
  );
  assert.ok(!("isError" in later));
});

test("a notify reaches only a member of the project's organization, and only delivers a message", async () => {
  const origin = await originThread();
  const stranger = await notifyUser(
    { sender: projectAgent, origin, userId: "user_2", text: "Checkout is down." },
    deps(),
  );
  assert.ok("isError" in stranger);
  assert.equal(stranger.error, "no_member");

  const sent = await notifyUser(
    { sender: projectAgent, origin, userId: "user_1", text: "Checkout is down." },
    deps(),
  );
  assert.ok(!("isError" in sent));
  const [stored] = await requests.listByOrigin(origin.id);
  assert.equal(stored?.intent, "notify");
  assert.equal(stored?.targetAgent, "user");
  assert.equal(stored?.targetUserId, "user_1");
  assert.equal(stored?.targetThreadId, null, "a notify opens no run: it only waits for delivery");
  assert.equal(stored?.status, "pending");
});

test("a project agent cannot ask, and a user agent cannot notify", async () => {
  const origin = await originThread();
  const ask = await askProjectAgent(
    { sender: projectAgent, origin, projectId: TARGET_PROJECT, question: "?" },
    deps(),
  );
  assert.ok("isError" in ask && ask.error === "not_allowed");
  const notify = await notifyUser({ sender: user, origin, userId: "user_1", text: "!" }, deps());
  assert.ok("isError" in notify && notify.error === "not_allowed");
});

test("a notify that reaches the user's channels is delivered at once", async () => {
  const origin = await originThread();
  const delivered: string[] = [];
  const sent = await notifyUser(
    { sender: projectAgent, origin, userId: "user_1", text: "Checkout is down." },
    {
      ...deps(),
      deliverNotify: async (request, senderName) => {
        delivered.push(`${senderName}: ${request.text}`);
        return true;
      },
    },
  );
  assert.ok(!("isError" in sent));
  assert.equal(sent.status, "delivered");
  assert.deepEqual(delivered, ["The agent of Agent: Checkout is down."]);
  const [stored] = await requests.listByOrigin(origin.id);
  assert.equal(stored?.status, "delivered");
});
