import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { z } from "zod";
import { createDrizzleAuditStore } from "@/lib/agents/audit/store";
import { createDrizzleRoutineStore } from "@/lib/agents/routines/store";
import { SYSTEM_ROUTINES } from "@/lib/agents/routines/system/definitions";
import type { AgentThread } from "@/lib/agents/threads/types";
import { buildCardTools, PROPOSE_TOOL_ID } from "@/lib/agents/tools/cards";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { dispatchOperation } from "@/lib/mcp/dispatch";
import { agentRoutineOperations } from "@/lib/mcp/operations/agent-routines";
import { buildRegistry, defineOperation, type Registry } from "@/lib/mcp/registry";
import type { getDb } from "@/lib/platform/db/client";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { actOnAgentCard } from "./actions";
import { type ApproverRights, approverRefusal } from "./rights";
import { createDrizzleCardStore } from "./store";
import type { Card } from "./types";

/**
 * The approver needs the right (plan decision approver-needs-the-right): accepting a card runs its
 * operation only when the approver could call it directly, with the same scope, role and
 * operation rules. A refusal leaves the card open and names the missing right.
 */

const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const THREAD = "44444444-4444-4444-8444-444444444444";
const NOW = new Date("2026-11-30T10:00:00Z");

let client: PGlite;
let db: ReturnType<typeof getDb>;
let evalRuns: string[];

const organization = { id: ORG, slug: "acme", effectivePlan: "pro" };
const projectAgent: McpAuthContext = { kind: "project-agent", projectId: PROJECT, organization };

const thread: AgentThread = {
  id: THREAD,
  projectId: PROJECT,
  organizationId: ORG,
  agent: "project",
  userId: null,
  title: "t",
  status: "running",
  runJobId: null,
  lastError: null,
  traceId: null,
  createdBy: "user_member",
  privateTo: null,
  reachOrganizationId: null,
  mode: "chat",
  createdAt: NOW,
  lastMessageAt: NOW,
};

/** A stand-in for an operation that needs a feature scope, as `run_eval` needs `evals:write`. */
const runEval = defineOperation({
  id: "run_eval",
  domain: "writes",
  title: "Run eval",
  description: "Run an eval.",
  scope: "project",
  mutates: true,
  apiKeyScope: "evals:write",
  params: z.object({ projectId: z.string().optional(), name: z.string() }),
  async execute(_ctx, params) {
    evalRuns.push(params.name);
    return { data: { ok: true } };
  },
});

function registry(): Registry {
  const routines = agentRoutineOperations({
    enabled: async () => true,
    routineDeps: (access, isAdmin) => ({
      ...access,
      isAdmin,
      store: createDrizzleRoutineStore(db),
      audit: createDrizzleAuditStore(db),
      scheduleRun: () => {},
      defaultBudgetUsd: 0.5,
      surface: "mcp",
      now: () => NOW,
    }),
  });
  return buildRegistry([...routines, runEval]);
}

async function propose(operationId: string, params: Record<string, unknown>, dedupeKey?: string) {
  const tools = buildCardTools(
    { registry: registry() },
    {
      thread,
      store: createDrizzleCardStore(db),
      limits: { dailyCap: 50, minSeverity: "info" },
      now: () => NOW,
    },
  );
  const proposed = (await (
    tools[PROPOSE_TOOL_ID] as unknown as { execute: (i: unknown, o: unknown) => Promise<unknown> }
  ).execute(
    {
      operationId,
      params,
      title: `Do ${operationId}`,
      summary: "s",
      severity: "medium",
      evidence: [],
      ...(dedupeKey ? { dedupeKey } : {}),
    },
    { toolCallId: "t", messages: [] },
  )) as { cardId?: string; outcome?: string };
  assert.ok(proposed.cardId, `the proposal is stored: ${JSON.stringify(proposed)}`);
  return proposed as { cardId: string; outcome: string };
}

/** Accept as the card path does: the approver check, then the call as the Project Agent. */
function accept(cardId: string, actor: string, rights: ApproverRights | null) {
  const reg = registry();
  return actOnAgentCard(
    { projectId: PROJECT, cardId, action: "accept" },
    {
      getSession: async () => ({ user: { id: actor, externalId: actor, name: actor } }),
      findProjectScope: async () => ({ project: { id: PROJECT }, organization: { id: ORG } }),
      enabled: async () => true,
      isRestricted: async () => false,
      store: createDrizzleCardStore(db),
      audit: createDrizzleAuditStore(db),
      checkApprover: (card: Card) => approverRefusal(card, rights, { registry: reg, organization }),
      applyOperation: async (card) => {
        const result = await dispatchOperation(
          card.action?.operationId ?? "",
          card.action?.params,
          { registry: reg, auth: projectAgent, onHold: async () => false },
        );
        return result.ok ? { ok: true, data: result.data } : { ok: false, message: result.message };
      },
      postToThread: async () => {},
      surface: "mcp",
      now: () => NOW,
    },
  );
}

async function systemRoutine() {
  const routines = createDrizzleRoutineStore(db);
  const found = (await routines.list(PROJECT, "user_member")).find((r) => r.origin === "system");
  assert.ok(found);
  return found;
}

before(async () => {
  client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'Agent', 'agent');
    insert into agent_threads (id, project_id, organization_id, title) values ('${THREAD}', '${PROJECT}', '${ORG}', 't');
  `);
  db = drizzle(client) as unknown as ReturnType<typeof getDb>;
  await createDrizzleRoutineStore(db).installSystem(SYSTEM_ROUTINES, async (ids) => ids, NOW);
});

beforeEach(async () => {
  evalRuns = [];
  await client.exec("delete from agent_cards; update agent_routines set enabled = true");
});

after(async () => {
  await client.close();
});

test("a member without the admin role cannot disable a system routine by accepting a card", async () => {
  const routine = await systemRoutine();
  const { cardId } = await propose("disable_agent_routine", { routineId: routine.id });

  const accepted = await accept(cardId, "user_member", { kind: "member", role: "member" });

  assert.equal(accepted.ok, false);
  assert.match(accepted.ok ? "" : accepted.error, /^You cannot accept this card: .*admin/);
  assert.equal((await systemRoutine()).enabled, true, "the system routine stays enabled");
  const card = await createDrizzleCardStore(db).getCard(PROJECT, cardId);
  assert.equal(card?.status, "open", "the card stays open for someone with the right");
});

test("an admin disables the same system routine by accepting the card", async () => {
  const routine = await systemRoutine();
  const { cardId } = await propose("disable_agent_routine", { routineId: routine.id });

  const accepted = await accept(cardId, "user_admin", { kind: "member", role: "admin" });

  assert.ok(accepted.ok, JSON.stringify(accepted));
  assert.equal(accepted.card.status, "resolved");
  assert.equal((await systemRoutine()).enabled, false);
});

const FULL_KEY: McpAuthContext = {
  kind: "api-key",
  projectId: PROJECT,
  apiKeyId: "key-1",
  scopes: ["*"],
  organization,
};

test("a full-access project key cannot disable a system routine, directly or through a card (ADR-0027)", async () => {
  const routine = await systemRoutine();
  const direct = await dispatchOperation(
    "disable_agent_routine",
    { routineId: routine.id },
    { registry: registry(), auth: FULL_KEY, onHold: async () => false },
  );
  assert.equal(direct.ok, false);
  assert.equal((await systemRoutine()).enabled, true, "the system routine stays enabled");

  const { cardId } = await propose("disable_agent_routine", { routineId: routine.id });
  const accepted = await accept(cardId, `project:${PROJECT}`, { kind: "api-key", scopes: ["*"] });
  assert.equal(accepted.ok, false);
  assert.equal((await systemRoutine()).enabled, true);
});

test("an API key without the scope of the card's operation cannot accept it", async () => {
  const { cardId } = await propose("run_eval", { name: "through-card" });

  const accepted = await accept(cardId, `project:${PROJECT}`, {
    kind: "api-key",
    scopes: ["mcp:read", "mcp:write"],
  });

  assert.equal(accepted.ok, false);
  assert.match(accepted.ok ? "" : accepted.error, /evals:write/);
  assert.deepEqual(evalRuns, [], "no eval ran");
  assert.equal((await createDrizzleCardStore(db).getCard(PROJECT, cardId))?.status, "open");
});

test("an API key with the scope accepts the card", async () => {
  const { cardId } = await propose("run_eval", { name: "through-card" });

  const accepted = await accept(cardId, `project:${PROJECT}`, {
    kind: "api-key",
    scopes: ["mcp:read", "mcp:write", "evals:write"],
  });

  assert.ok(accepted.ok, JSON.stringify(accepted));
  assert.deepEqual(evalRuns, ["through-card"]);
});

test("someone who is not a member of the organization cannot accept", async () => {
  const { cardId } = await propose("run_eval", { name: "through-card" });

  const accepted = await accept(cardId, "user_gone", null);

  assert.equal(accepted.ok, false);
  assert.match(accepted.ok ? "" : accepted.error, /^You cannot accept this card/);
  assert.deepEqual(evalRuns, []);
});

test("a later run with the same dedupe key cannot change the call of an open card", async () => {
  const first = await propose("run_eval", { name: "what-the-member-saw" }, "eval-drift");
  const second = await propose("run_eval", { name: "what-a-later-run-wrote" }, "eval-drift");

  assert.notEqual(second.cardId, first.cardId, "a changed call makes a new card");
  const store = createDrizzleCardStore(db);
  const old = await store.getCard(PROJECT, first.cardId);
  assert.equal(old?.status, "superseded", "the old approval target is gone");
  assert.deepEqual(old?.action?.params, { name: "what-the-member-saw" }, "its call is unchanged");

  const stale = await accept(first.cardId, "user_admin", { kind: "member", role: "admin" });
  assert.equal(stale.ok, false, "the superseded card cannot be accepted");
  assert.deepEqual(evalRuns, []);

  const links = await store.listLinks([second.cardId]);
  assert.ok(
    links.some((l) => l.kind === "supersedes" && l.toCardId === first.cardId),
    JSON.stringify(links),
  );
});

test("the same call with the same dedupe key updates the open card in place", async () => {
  const first = await propose("run_eval", { name: "same" }, "eval-same");
  const second = await propose("run_eval", { name: "same" }, "eval-same");

  assert.equal(second.cardId, first.cardId);
  assert.equal(second.outcome, "updated");
});
