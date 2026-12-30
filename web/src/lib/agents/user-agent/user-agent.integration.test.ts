import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { trace } from "@opentelemetry/api";
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { INVOKE_TOOL_ID } from "@ratel-ai/sdk";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { z } from "zod";
import { createDrizzleAuditStore } from "@/lib/agents/audit/store";
import type { RequestDeps } from "@/lib/agents/requests/protocol";
import { createDrizzleRequestStore } from "@/lib/agents/requests/store";
import { createDrizzleRoutineStore } from "@/lib/agents/routines/store";
import type { StepResult } from "@/lib/agents/runtime/model";
import { runAgentTurn } from "@/lib/agents/runtime/run";
import { agentUsage } from "@/lib/agents/schema";
import { createDrizzleApprovalStore } from "@/lib/agents/threads/approvals";
import { createDrizzleThreadStore, type ThreadStore } from "@/lib/agents/threads/store";
import { type AgentThread, messageText } from "@/lib/agents/threads/types";
import { ASK_PROJECT_AGENT_TOOL_ID } from "@/lib/agents/tools/requests";
import { CREATE_ROUTINE_TOOL_ID } from "@/lib/agents/tools/routines";
import { buildAgentToolset } from "@/lib/agents/tools/toolset";
import type { ExportableTextRule } from "@/lib/contracts/telemetry";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { dispatchOperation } from "@/lib/mcp/dispatch";
import { assembleOperations } from "@/lib/mcp/operations";
import {
  defaultProjectAgentDeps,
  projectAgentOperations,
} from "@/lib/mcp/operations/project-agent";
import { buildRegistry, defineOperation } from "@/lib/mcp/registry";
import { isMcpToolSpan } from "@/lib/mcp/telemetry/export";
import type { getDb } from "@/lib/platform/db/client";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { FilteredSpanProcessor } from "@/lib/platform/otel/ratel-export";
import { TextGuardExporter } from "@/lib/platform/otel/text-guard";
import {
  listUserAgentThreads,
  readUserAgentThread,
  sendUserAgentMessage,
  type UserAgentActionDeps,
  type UserAgentCaller,
} from "./actions";
import { WorkedOrganization } from "./billing";
import type { UserAgentIdentity } from "./identity";
import { buildUserAgentToolset } from "./toolset";

const ORG = "22222222-2222-4222-8222-222222222222";
const OTHER_ORG = "44444444-4444-4444-8444-444444444444";
const HOME = "11111111-1111-4111-8111-111111111111";
const SHOP = "33333333-3333-4333-8333-333333333333";
const FOREIGN = "55555555-5555-4555-8555-555555555555";
const PROJECT_ORG: Record<string, string> = { [HOME]: ORG, [SHOP]: ORG, [FOREIGN]: OTHER_ORG };
const ORGANIZATION = { id: ORG, slug: "acme", effectivePlan: "pro" };

const identity: UserAgentIdentity = {
  userId: "user_1",
  externalUserId: "ext_1",
  name: "Ada's agent",
  memberships: [{ organizationId: ORG, role: "member", organization: ORGANIZATION }],
};
const caller: UserAgentCaller = {
  userId: "user_1",
  externalUserId: "ext_1",
  name: "Ada",
  memberships: identity.memberships,
};

const MARKER = "MARKER-words-of-another-organization";
/** The rule of an edition: only the text of the first organization may leave. */
const editionRule: ExportableTextRule = async () => new Set([ORG]);

/** The spans that `call` makes, through the text guard of the exports: how many, and any text. */
async function exportedText(call: () => unknown, rule: ExportableTextRule | undefined) {
  const out = new InMemorySpanExporter();
  const guard = new TextGuardExporter(out, {
    loadRule: async () => rule,
    organizationsOfProjects: async (ids) =>
      new Map(ids.flatMap((id) => (PROJECT_ORG[id] ? [[id, PROJECT_ORG[id]] as const] : []))),
    warn: () => {},
  });
  const provider = new BasicTracerProvider({
    // As the MCP export: without the filter, the spans of the Ratel SDK would count too.
    spanProcessors: [new FilteredSpanProcessor(new SimpleSpanProcessor(guard), isMcpToolSpan)],
  });
  trace.setGlobalTracerProvider(provider);
  try {
    await call();
    await provider.forceFlush();
    const spans = out.getFinishedSpans();
    return {
      spans: spans.length,
      text: JSON.stringify(spans.map(({ attributes }) => attributes)).includes(MARKER),
    };
  } finally {
    trace.disable();
  }
}

/** A project read that says which project it read. */
const peek = defineOperation({
  id: "peek_project",
  domain: "observability",
  title: "Peek",
  description: "Read one project's error count.",
  scope: "project",
  mutates: false,
  contentAccess: "none",
  params: z.object({ projectId: z.string().optional(), note: z.string().optional() }),
  async execute(ctx) {
    return { data: { projectId: ctx.projectId, errors: 3 } };
  },
});

let client: PGlite;
let db: ReturnType<typeof getDb>;
let threads: ThreadStore;

before(async () => {
  client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values
      ('${ORG}', 'Acme', 'acme'), ('${OTHER_ORG}', 'Other', 'other');
    insert into projects (id, organization_id, name, slug, created_at) values
      ('${HOME}', '${ORG}', 'Home', 'home', '2026-01-01'),
      ('${SHOP}', '${ORG}', 'Shop', 'shop', '2026-02-01'),
      ('${FOREIGN}', '${OTHER_ORG}', 'Foreign', 'foreign', '2026-01-01');
  `);
  db = drizzle(client) as unknown as ReturnType<typeof getDb>;
  threads = createDrizzleThreadStore(db);
});

after(async () => {
  await client.close();
});

function actionDeps(): UserAgentActionDeps {
  return {
    store: threads,
    homeProject: async (organizationIds) => {
      const id = [HOME, SHOP, FOREIGN].find((p) => organizationIds.includes(PROJECT_ORG[p] ?? ""));
      return id ? { projectId: id, organizationId: PROJECT_ORG[id] ?? "" } : null;
    },
    scheduleRun: () => {},
  };
}

function requestDeps(): RequestDeps {
  return {
    requests: createDrizzleRequestStore(db),
    threads,
    projectOrganization: async (projectId) => PROJECT_ORG[projectId] ?? null,
    isMember: async () => false,
    now: () => new Date(),
  };
}

async function toolset(thread: AgentThread, worked: WorkedOrganization, as = identity) {
  return buildUserAgentToolset(
    {
      thread,
      identity: as,
      threads,
      routines: {
        store: createDrizzleRoutineStore(db),
        audit: createDrizzleAuditStore(db),
        defaultBudgetUsd: 0.5,
        // A day ago: the routine's first slot is already due now.
        now: () => new Date(Date.now() - 86_400_000),
      },
      requests: requestDeps(),
      projectOwner: async (projectId) =>
        PROJECT_ORG[projectId] ? { organizationId: PROJECT_ORG[projectId] } : null,
      worked,
      onHold: async () => false,
    },
    { operations: () => [peek], evalsEnabled: async () => false },
  );
}

async function newUserThread(text = "how are my projects?") {
  const sent = await sendUserAgentMessage({ text }, caller, actionDeps());
  assert.ok(sent.ok);
  const thread = await threads.getThread(sent.threadId);
  assert.ok(thread);
  return thread;
}

const callTool = (
  tools: Awaited<ReturnType<typeof toolset>>["tools"],
  id: string,
  input: unknown,
) => tools[id]?.execute?.(input, { toolCallId: "c1", messages: [], context: {} });

test("a message opens a thread of the caller's own agent, outside every project's Agent tab", async () => {
  const thread = await newUserThread();
  assert.equal(thread.agent, "user");
  assert.equal(thread.userId, "user_1");
  assert.equal(
    thread.projectId,
    HOME,
    "a new thread goes to the home project, where its run queues",
  );
  assert.equal(thread.status, "running");
  assert.ok(!(await threads.listThreads(HOME, 50, "user_1")).some((t) => t.id === thread.id));

  const listed = await listUserAgentThreads({ status: "all" }, caller, actionDeps());
  assert.ok(listed.ok && listed.threads.some((t) => t.id === thread.id));
  const read = await readUserAgentThread({ threadId: thread.id }, caller, actionDeps());
  assert.ok(read.ok);
  assert.equal(messageText(read.messages[0] ?? { parts: [] }), "how are my projects?");
});

test("another user cannot read or write a user agent's thread, and a user of no organization is refused", async () => {
  const thread = await newUserThread();
  const other = { ...caller, userId: "user_2" };
  const read = await readUserAgentThread({ threadId: thread.id }, other, actionDeps());
  assert.deepEqual(read, { ok: false, error: "This thread does not exist." });
  const write = await sendUserAgentMessage(
    { text: "hi", threadId: thread.id },
    other,
    actionDeps(),
  );
  assert.equal(write.ok, false);
  const alone = await sendUserAgentMessage(
    { text: "hi" },
    { ...caller, memberships: [] },
    actionDeps(),
  );
  assert.equal(alone.ok, false);
});

test("the user agent's calls export no text where the edition has a rule, also after its user left an organization", async () => {
  const thread = await newUserThread();
  // The user left the other organization; the thread can still hold its words.
  const { tools } = await toolset(thread, new WorkedOrganization({ organizationId: ORG }));
  const args = { projectId: SHOP, note: MARKER };
  const call = () => callTool(tools, INVOKE_TOOL_ID, { toolId: "peek_project", args });
  assert.deepEqual(await exportedText(call, editionRule), { spans: 1, text: false });
  assert.deepEqual(await exportedText(call, undefined), { spans: 1, text: true });
});

test("a project agent that was asked by a user's agent exports no text, now or in a later run", async () => {
  const thread = await newUserThread();
  const { tools } = await toolset(thread, new WorkedOrganization({ organizationId: ORG }));
  const asked = (await callTool(tools, ASK_PROJECT_AGENT_TOOL_ID, {
    projectId: SHOP,
    question: `Is this in the shop too: ${MARKER}?`,
  })) as { targetThreadId: string };
  const auth = {
    kind: "project-agent" as const,
    projectId: SHOP,
    organization: ORGANIZATION,
  };
  const args = { note: MARKER };
  // The run that answers, and a run of another thread, which can recall what the first one kept.
  for (const threadId of [asked.targetThreadId, undefined]) {
    const agent = await buildAgentToolset(
      { auth: { ...auth, ...(threadId ? { threadId } : {}) } },
      { operations: () => [peek], evalsEnabled: async () => false },
    );
    const call = () => callTool(agent.tools, INVOKE_TOOL_ID, { toolId: "peek_project", args });
    assert.deepEqual(await exportedText(call, editionRule), { spans: 1, text: false });
    assert.deepEqual(await exportedText(call, undefined), { spans: 1, text: true });
  }
  // A member's MCP client reads the thread that holds the question: the tool as the server lists
  // it, on this test's database.
  const onTestDb = projectAgentOperations({
    ...defaultProjectAgentDeps,
    store: () => threads,
    approvals: () => createDrizzleApprovalStore(db),
  }).find(({ id }) => id === "get_agent_thread");
  const listed = assembleOperations().find(({ id }) => id === "get_agent_thread");
  assert.ok(onTestDb && listed);
  const registry = buildRegistry([{ ...listed, execute: onTestDb.execute }]);
  const member: McpAuthContext = {
    kind: "api-key",
    projectId: SHOP,
    apiKeyId: "key",
    scopes: ["*"],
    organization: ORGANIZATION,
  };
  const read = () =>
    dispatchOperation(
      "get_agent_thread",
      { threadId: asked.targetThreadId },
      { contentOptIn: async () => true, registry, auth: member },
    );
  assert.deepEqual(await exportedText(read, editionRule), { spans: 1, text: false });
  assert.deepEqual(await exportedText(read, undefined), { spans: 1, text: true });
});

test("the user agent's tools reach every project of its user's organizations and nothing else", async () => {
  const thread = await newUserThread();
  const worked = new WorkedOrganization({ organizationId: ORG });
  const { tools } = await toolset(thread, worked);

  const own = (await callTool(tools, INVOKE_TOOL_ID, {
    toolId: "peek_project",
    args: { projectId: SHOP },
  })) as { ok: boolean; data?: { projectId: string } };
  assert.equal(own.ok, true);
  assert.equal(own.data?.projectId, SHOP);

  const foreign = (await callTool(tools, INVOKE_TOOL_ID, {
    toolId: "peek_project",
    args: { projectId: FOREIGN },
  })) as { ok: boolean; error?: string };
  assert.equal(foreign.ok, false, "a project of another organization is out of reach");
  assert.equal(foreign.error, "not_found");

  const unnamed = (await callTool(tools, INVOKE_TOOL_ID, {
    toolId: "peek_project",
    args: {},
  })) as { ok: boolean };
  assert.equal(unnamed.ok, false, "a call must name its project");

  const asked = (await callTool(tools, ASK_PROJECT_AGENT_TOOL_ID, {
    projectId: FOREIGN,
    question: "show me your traces",
  })) as { error?: string };
  assert.equal(asked.error, "no_access");
  assert.equal((await threads.listThreads(FOREIGN, 10, "user_1")).length, 0, "nothing reached it");
});

test("usage names the organization the run worked on, and marks a guess before it worked on one", async () => {
  const thread = await newUserThread("errors in the shop?");
  const worked = new WorkedOrganization({ organizationId: ORG });
  const usage = { inputTokens: 10, outputTokens: 5, cachedTokens: 0 };
  const steps: Array<(tools: Awaited<ReturnType<typeof toolset>>["tools"]) => Promise<StepResult>> =
    [
      async () => ({
        text: "Let me look.",
        toolCalls: [],
        responseMessages: [{ role: "assistant", content: "Let me look." }],
        finished: false,
        usage,
      }),
      async (tools) => {
        const input = { toolId: "peek_project", args: { projectId: SHOP } };
        const output = await callTool(tools, INVOKE_TOOL_ID, input);
        return {
          text: "",
          toolCalls: [{ toolCallId: "c1", toolName: INVOKE_TOOL_ID, input, output }],
          responseMessages: [{ role: "assistant", content: "peeked" }],
          finished: false,
          usage,
        };
      },
      async () => ({
        text: "The shop has 3 errors.",
        toolCalls: [],
        responseMessages: [{ role: "assistant", content: "The shop has 3 errors." }],
        finished: true,
        usage,
      }),
    ];
  const summary = await runAgentTurn(
    { id: thread.runJobId ?? "", projectId: thread.projectId, payload: { threadId: thread.id } },
    {
      store: threads,
      model: {
        step: async (input) => {
          const next = steps.shift();
          assert.ok(next);
          return next(input.tools);
        },
        decide: async () => ({ decision: "queue", usage }),
      },
      toolset: (runThread) => toolset(runThread, worked),
      billing: () => worked.billing(),
      models: { cheap: "cheap", strong: "strong" },
      budgetUsd: 1,
      maxSteps: 4,
      price: () => 0.001,
      track: (_model, call) => call(),
      traceId: () => undefined,
    },
  );
  assert.equal(summary.status, "idle");
  const rows = await db.select().from(agentUsage).where(eq(agentUsage.threadId, thread.id));
  assert.equal(rows.length, 3);
  const [first, second, third] = rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  // No tool named a project yet: the home's organization, marked as a guess.
  assert.deepEqual(
    [first?.organizationId, first?.organizationGuess, first?.projectId],
    [ORG, true, null],
  );
  // The call that read the shop, and the ones after it: the shop's organization.
  assert.deepEqual([second?.organizationId, second?.organizationGuess], [ORG, false]);
  assert.deepEqual([third?.organizationId, third?.organizationGuess], [ORG, false]);
  assert.equal(third?.userId, "user_1");
});

test("a routine the user asked for runs on schedule in the user agent's thread, where its result waits", async () => {
  const thread = await newUserThread("every morning at 9, tell me which project had errors");
  // The run takes the message: the routine tool reads it as the consent.
  await threads.takeNewMessages(thread.id, thread.runJobId ?? "");
  const { tools } = await toolset(thread, new WorkedOrganization({ organizationId: ORG }));
  const created = (await callTool(tools, CREATE_ROUTINE_TOOL_ID, {
    name: "Morning errors",
    instructions: "Tell me which project had errors yesterday.",
    kind: "periodic",
    schedule: "0 9 * * *",
    timeZone: "UTC",
    scope: "project",
  })) as { routineId?: string; error?: string; message?: string };
  assert.ok(created.routineId, created.message);

  const routines = createDrizzleRoutineStore(db);
  const routine = await routines.get(created.routineId);
  assert.equal(routine?.agent, "user");
  assert.equal(routine?.scope, "user", "a user agent's routine is its user's only");
  assert.equal(routine?.userId, "user_1");
  assert.ok(!(await routines.list(HOME, "user_1")).some((r) => r.id === routine?.id));

  const started = await routines.enqueueDue(new Date());
  const run = started.find((entry) => entry.runId);
  assert.ok(run, "the due slot starts a run");
  const runThread = await threads.getThread(run.threadId);
  assert.equal(runThread?.agent, "user");
  assert.equal(runThread?.userId, "user_1");

  await runAgentTurn(
    { id: run.jobId, projectId: HOME, payload: { threadId: run.threadId } },
    {
      store: threads,
      model: {
        step: async () => ({
          text: "Yesterday only the shop had errors: 3.",
          toolCalls: [],
          responseMessages: [{ role: "assistant", content: "done" }],
          finished: true,
          usage: { inputTokens: 1, outputTokens: 1, cachedTokens: 0 },
        }),
        decide: async () => ({
          decision: "queue",
          usage: { inputTokens: 0, outputTokens: 0, cachedTokens: 0 },
        }),
      },
      toolset: (t) => toolset(t, new WorkedOrganization({ organizationId: ORG })),
      models: { cheap: "cheap", strong: "strong" },
      budgetUsd: 1,
      maxSteps: 4,
      price: () => 0,
      track: (_model, call) => call(),
      traceId: () => undefined,
    },
  );

  // The next MCP session: the result waits in the user's agent threads.
  const listed = await listUserAgentThreads({ status: "closed" }, caller, actionDeps());
  assert.ok(listed.ok);
  const result = listed.threads.find((t) => t.id === run.threadId);
  assert.ok(result, "the routine's thread is the user's");
  const read = await readUserAgentThread({ threadId: run.threadId }, caller, actionDeps());
  assert.ok(read.ok);
  assert.equal(
    messageText(read.messages.at(-1) ?? { parts: [] }),
    "Yesterday only the shop had errors: 3.",
  );
});
