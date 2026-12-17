import assert from "node:assert/strict";
import { test } from "node:test";
import type { DecideInput, DecideResult } from "@/lib/agents/fix-requests/decide";
import type { FixRequestRow } from "@/lib/agents/fix-requests/schema";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { McpOperationError } from "@/lib/mcp/errors";
import { assembleOperations } from "@/lib/mcp/operations";
import { getLogger } from "@/lib/platform/logger";
import { type FixRequestOperationDeps, fixRequestOperations } from "./fix-requests";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const REQUEST = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const row: FixRequestRow = {
  id: REQUEST,
  projectId: PROJECT,
  fixId: "craft:1",
  decision: "approve",
  fixKey: "k1",
  status: "resolved",
  closeReason: null,
  outcome: "approved",
  cardId: null,
  question: "Approve?",
  evidence: [],
  input: null,
  decidedBy: "user-1",
  decidedByName: null,
  decidedVia: "mcp",
  decidedAt: new Date("2026-12-16T10:00:00Z"),
  closedAt: null,
  createdAt: new Date("2026-12-16T09:00:00Z"),
};

function harness(over: Partial<FixRequestOperationDeps> = {}) {
  const calls: DecideInput[] = [];
  const queued: string[] = [];
  const deps: FixRequestOperationDeps = {
    enabled: async () => true,
    list: async () => [],
    decide: async (input) => {
      calls.push(input);
      return { ok: true, request: row };
    },
    afterDecision: async (projectId) => {
      queued.push(projectId);
    },
    stageOf: async () => null,
    ...over,
  };
  const ops = new Map(fixRequestOperations(deps).map((operation) => [operation.id, operation]));
  const run = (id: string, auth: McpAuthContext, params: Record<string, unknown>) => {
    const operation = ops.get(id);
    assert.ok(operation);
    return operation.execute(
      { auth, projectId: PROJECT, organizationId: "org-1", logger: getLogger("test") },
      operation.params.parse({ projectId: PROJECT, ...params }),
    );
  };
  return { run, calls, queued };
}

const member: McpAuthContext = {
  kind: "oauth",
  externalUserId: "user-1",
  userId: "u1",
  memberships: [],
} as unknown as McpAuthContext;
const agent: McpAuthContext = {
  kind: "project-agent",
  projectId: PROJECT,
  organization: null,
};

test("decide_fix_request decides as the caller and queues a reconcile", async () => {
  const { run, calls, queued } = harness();
  const result = await run("decide_fix_request", member, {
    requestId: REQUEST,
    outcome: "approved",
  });
  assert.equal((result.data as { request: { outcome: string } }).request.outcome, "approved");
  assert.deepEqual(calls[0]?.actor, { id: "user-1", name: null });
  assert.equal(calls[0]?.via, "mcp");
  assert.deepEqual(queued, [PROJECT]);
});

test("decide_fix_request takes handed_off: a hand-off of a fix to the caller's coding agent", async () => {
  const { run, calls } = harness();
  await run("decide_fix_request", member, { requestId: REQUEST, outcome: "handed_off" });
  assert.equal(calls[0]?.outcome, "handed_off");
});

test("a decision answers the fix's stage as read after it, with a hint that matches", async () => {
  const handedOff: FixRequestRow = { ...row, decision: "handoff", outcome: "handed_off" };
  const read: string[] = [];
  const handoff = harness({
    decide: async () => ({ ok: true, request: handedOff }),
    stageOf: async (projectId, fixId) => {
      read.push(`${projectId}:${fixId}`);
      return "handed_off";
    },
  });
  const done = await handoff.run("decide_fix_request", member, {
    requestId: REQUEST,
    outcome: "handed_off",
  });
  assert.deepEqual(read, [`${PROJECT}:craft:1`]);
  assert.equal((done.data as { stage?: string }).stage, "handed_off");
  assert.match(done.hint ?? "", /handed off to your coding agent/);
  assert.match(done.hint ?? "", /handed_off until mark_fix_shipped/);
  assert.doesNotMatch(done.hint ?? "", /applying|Applied/);

  const approved = await harness({ stageOf: async () => "applying" }).run(
    "decide_fix_request",
    member,
    { requestId: REQUEST, outcome: "approved" },
  );
  assert.equal((approved.data as { stage?: string }).stage, "applying");
  assert.match(approved.hint ?? "", /applying until mark_fix_shipped/);

  // A stage that moved on (shipped at the same time) is said as it is.
  const shipped = await harness({ stageOf: async () => "shipped" }).run(
    "decide_fix_request",
    member,
    { requestId: REQUEST, outcome: "approved" },
  );
  assert.equal((shipped.data as { stage?: string }).stage, "shipped");
  assert.match(shipped.hint ?? "", /get_fix/);

  // No stage read (the fix left the open list): no stage, and get_fix says the rest.
  const none = await harness().run("decide_fix_request", member, {
    requestId: REQUEST,
    outcome: "approved",
  });
  assert.equal((none.data as { stage?: string }).stage, undefined);
});

test("Approve & publish passes the person's publish, and answers the version it made live", async () => {
  const { run, calls } = harness({
    decide: async (input) => {
      calls.push(input);
      return {
        ok: true,
        request: { ...row, fixId: "prompt:1" },
        published: { promptId: "p1", promptName: "support-agent", version: 2 },
      };
    },
    stageOf: async () => "shipped",
  });
  const result = await run("decide_fix_request", member, {
    requestId: REQUEST,
    outcome: "approved",
    publish: true,
  });
  assert.equal(calls[0]?.publish, true);
  assert.deepEqual((result.data as { published?: unknown }).published, {
    promptId: "p1",
    promptName: "support-agent",
    version: 2,
  });
  assert.match(result.hint ?? "", /Published as support-agent v2/);
  assert.match(result.hint ?? "", /restore/i);
});

test("a card's call runs as the Project Agent, which decides in the accepting member's name", async () => {
  const { run, calls } = harness();
  await run("decide_fix_request", agent, { requestId: REQUEST, outcome: "approved" });
  assert.equal(calls[0]?.actor.projectAgent, true);
});

test("a lost race and a moved fix answer conflict; a missing request answers not_found", async () => {
  const answers: DecideResult[] = [
    { ok: false, error: "conflict", message: "Already decided by Alice." },
    { ok: false, error: "stale", message: "This fix changed." },
    { ok: false, error: "not_found", message: "gone" },
  ];
  for (const [answer, code] of [
    [answers[0], "conflict"],
    [answers[1], "conflict"],
    [answers[2], "not_found"],
  ] as const) {
    const { run, queued } = harness({ decide: async () => answer as DecideResult });
    await assert.rejects(
      run("decide_fix_request", member, { requestId: REQUEST, outcome: "approved" }),
      (error: unknown) => error instanceof McpOperationError && error.code === code,
    );
    // A moved fix queues a reconcile, so the request closes and a new one opens if still needed.
    assert.deepEqual(queued, answer === answers[1] ? [PROJECT] : []);
  }
});

test("with the switch off for the project the tools refuse, and they are not listed for a caller without it", async () => {
  const { run } = harness({ enabled: async () => false });
  await assert.rejects(
    run("list_fix_requests", member, {}),
    (error: unknown) => error instanceof McpOperationError && error.code === "forbidden",
  );
  const ids = (options: { fixRequests?: boolean }) =>
    assembleOperations({ clickhouse: false, ...options }).map((operation) => operation.id);
  assert.ok(!ids({}).includes("decide_fix_request"));
  assert.ok(ids({ fixRequests: true }).includes("decide_fix_request"));
  assert.ok(ids({ fixRequests: true }).includes("list_fix_requests"));
});
