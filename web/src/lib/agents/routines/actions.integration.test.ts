import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createDrizzleAuditStore } from "@/lib/agents/audit/store";
import { createDrizzleThreadStore } from "@/lib/agents/threads/store";
import { buildRoutineTools, CREATE_ROUTINE_TOOL_ID } from "@/lib/agents/tools/routines";
import type { getDb } from "@/lib/platform/db/client";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import {
  changeAgentRoutine,
  createAgentRoutine,
  disableAgentRoutine,
  enableAgentRoutine,
  listAgentRoutineRuns,
  listAgentRoutines,
  type RoutineActionDeps,
  runAgentRoutine,
} from "./actions";
import { createDrizzleRoutineStore } from "./store";

const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-11-25T10:30:00Z");

let client: PGlite;
let db: ReturnType<typeof getDb>;

type Member = { id: string; admin?: boolean };

function deps(
  member: Member = { id: "user_1" },
): RoutineActionDeps & { scheduled: string[]; invalidated: string[] } {
  const scheduled: string[] = [];
  const invalidated: string[] = [];
  return {
    getSession: async () => ({
      user: { id: member.id, externalId: member.id, name: member.id.toUpperCase() },
    }),
    findProjectScope: async (projectId) =>
      projectId === PROJECT ? { project: { id: PROJECT }, organization: { id: ORG } } : null,
    isRestricted: async () => false,
    isAdmin: async () => member.admin === true,
    store: createDrizzleRoutineStore(db),
    audit: createDrizzleAuditStore(db),
    scheduleRun: (projectId) => scheduled.push(projectId),
    defaultBudgetUsd: 0.5,
    surface: "ui",
    invalidate: (projectId) => invalidated.push(projectId),
    now: () => NOW,
    scheduled,
    invalidated,
  };
}

const weekly = {
  projectId: PROJECT,
  name: "Error rate check",
  instructions: "Check that the error rate is under 2%.",
  kind: "periodic",
  schedule: "0 9 * * 1",
  timeZone: "Europe/Rome",
};

async function auditRows() {
  const rows = await client.query<{
    operation_id: string;
    consent: string;
    surface: string;
    approver_id: string;
    before: unknown;
    after: { enabled?: boolean } | null;
    message_id: string | null;
  }>(
    "select operation_id, consent, surface, approver_id, before, after, message_id from agent_audit_entries order by created_at, id",
  );
  return rows.rows;
}

before(async () => {
  client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'Agent', 'agent');
  `);
  db = drizzle(client) as unknown as ReturnType<typeof getDb>;
});

beforeEach(async () => {
  await client.exec(
    "delete from agent_audit_entries; delete from agent_routines; delete from jobs; delete from agent_threads",
  );
});

after(async () => {
  await client.close();
});

test("a member creates a routine: the member owns it, its next slot is set, an audit entry is written", async () => {
  const created = await createAgentRoutine(weekly, deps());
  assert.ok(created.ok);
  assert.equal(created.routine.origin, "user");
  assert.equal(created.routine.ownerId, "user_1");
  assert.equal(created.routine.budgetUsd, 0.5);
  assert.equal(created.routine.nextRunAt?.toISOString(), "2026-11-30T08:00:00.000Z");
  const [entry] = await auditRows();
  assert.equal(entry.operation_id, "create_agent_routine");
  assert.equal(entry.consent, "member");
  assert.equal(entry.surface, "ui");
  assert.equal(entry.approver_id, "user_1");
});

test("a periodic routine needs a valid schedule; a manual one drops it", async () => {
  const none = await createAgentRoutine({ ...weekly, schedule: null }, deps());
  assert.deepEqual(none, { ok: false, error: "A periodic routine needs a schedule." });
  const bad = await createAgentRoutine({ ...weekly, schedule: "*/1 * * * *" }, deps());
  assert.equal(bad.ok, false);
  const manual = await createAgentRoutine({ ...weekly, kind: "manual" }, deps());
  assert.ok(manual.ok);
  assert.equal(manual.routine.schedule, null);
  assert.equal(manual.routine.nextRunAt, null);
  const empty = await createAgentRoutine({ ...weekly, name: "" }, deps());
  assert.equal(empty.ok, false);
});

test("a change keeps the fields it does not name and writes before and after", async () => {
  const created = await createAgentRoutine(weekly, deps());
  assert.ok(created.ok);
  const changed = await changeAgentRoutine(
    { projectId: PROJECT, routineId: created.routine.id, schedule: "0 8 * * 1" },
    deps({ id: "user_2" }),
  );
  assert.ok(changed.ok);
  assert.equal(changed.routine.timeZone, "Europe/Rome");
  assert.equal(changed.routine.name, "Error rate check");
  assert.equal(changed.routine.nextRunAt?.toISOString(), "2026-11-30T07:00:00.000Z");
  const entries = await auditRows();
  assert.equal(entries[1].operation_id, "change_agent_routine");
  assert.equal(entries[1].approver_id, "user_2");
  assert.ok(entries[1].before);
  assert.ok(entries[1].after);
});

test("pause and enable are audited, and a paused routine is not due", async () => {
  const created = await createAgentRoutine(weekly, deps());
  assert.ok(created.ok);
  const paused = await disableAgentRoutine(
    { projectId: PROJECT, routineId: created.routine.id },
    deps(),
  );
  assert.ok(paused.ok);
  assert.equal(paused.routine.enabled, false);
  assert.equal(paused.routine.nextRunAt, null);
  const enabled = await enableAgentRoutine(
    { projectId: PROJECT, routineId: created.routine.id },
    deps(),
  );
  assert.ok(enabled.ok);
  assert.ok(enabled.routine.nextRunAt);
  const ops = (await auditRows()).map((entry) => entry.operation_id);
  assert.deepEqual(ops, ["create_agent_routine", "disable_agent_routine", "enable_agent_routine"]);
});

test("only an organization admin disables or changes a system routine", async () => {
  await client.exec(`
    insert into agent_routines (id, project_id, organization_id, name, instructions, kind, schedule, origin, budget_usd)
    values ('77777777-7777-4777-8777-777777777777', '${PROJECT}', '${ORG}', 'Trace sweep', 'Sweep.', 'periodic', '0 * * * *', 'system', 0.5)
  `);
  const routineId = "77777777-7777-4777-8777-777777777777";
  const refused = await disableAgentRoutine({ projectId: PROJECT, routineId }, deps());
  assert.equal(refused.ok, false);
  const changeRefused = await changeAgentRoutine(
    { projectId: PROJECT, routineId, instructions: "Do nothing." },
    deps(),
  );
  assert.equal(changeRefused.ok, false);
  const admin = await disableAgentRoutine(
    { projectId: PROJECT, routineId },
    deps({ id: "admin_1", admin: true }),
  );
  assert.ok(admin.ok);
  const memberRun = await runAgentRoutine({ projectId: PROJECT, routineId }, deps());
  assert.ok(memberRun.ok, "every member runs a system routine");
});

test("a run now starts a job, schedules the drain, and shows in the run history", async () => {
  const created = await createAgentRoutine(weekly, deps());
  assert.ok(created.ok);
  const member = deps();
  const ran = await runAgentRoutine({ projectId: PROJECT, routineId: created.routine.id }, member);
  assert.ok(ran.ok);
  assert.deepEqual(member.scheduled, [PROJECT]);
  const history = await listAgentRoutineRuns(
    { projectId: PROJECT, routineId: created.routine.id },
    deps(),
  );
  assert.ok(history.ok);
  assert.equal(history.runs.length, 1);
  assert.equal(history.runs[0].trigger, "manual");
  assert.equal(history.runs[0].threadId, ran.threadId);
  assert.equal((await auditRows()).at(-1)?.operation_id, "run_agent_routine");
});

test("a user routine is its member's only", async () => {
  const mine = await createAgentRoutine({ ...weekly, scope: "user" }, deps());
  assert.ok(mine.ok);
  const listed = await listAgentRoutines({ projectId: PROJECT }, deps({ id: "user_2" }));
  assert.ok(listed.ok);
  assert.equal(listed.routines.length, 0);
  const other = await runAgentRoutine(
    { projectId: PROJECT, routineId: mine.routine.id },
    deps({ id: "user_2" }),
  );
  assert.deepEqual(other, { ok: false, error: "This routine does not exist." });
});

test("the agent creates a routine a member asked for in the thread, audited as their command", async () => {
  const threads = createDrizzleThreadStore(db);
  const routineRun = await createAgentRoutine({ ...weekly, kind: "manual" }, deps());
  assert.ok(routineRun.ok);
  const started = await runAgentRoutine(
    { projectId: PROJECT, routineId: routineRun.routine.id },
    deps(),
  );
  assert.ok(started.ok);
  const runThread = await threads.getThread(started.threadId);
  assert.ok(runThread?.runJobId);
  await threads.takeNewMessages(runThread.id, runThread.runJobId);
  const inRun = buildRoutineTools({ thread: runThread, threads, routines: deps() });
  const refused = await (
    inRun[CREATE_ROUTINE_TOOL_ID].execute as (a: unknown, o: unknown) => Promise<{ error?: string }>
  )({ name: "x", instructions: "y", kind: "manual" }, {});
  assert.equal(refused.error, "not_a_command", "a routine's run has no member's command");
  await client.exec("delete from agent_audit_entries");

  const posted = await threads.postMessage({
    projectId: PROJECT,
    organizationId: ORG,
    authorId: "user_1",
    authorName: "Ada",
    text: "check every Monday that the error rate is under 2%",
  });
  const thread = await threads.getThread(posted.threadId);
  assert.ok(thread?.runJobId);
  await threads.takeNewMessages(thread.id, thread.runJobId);
  const member = deps();
  const tools = buildRoutineTools({ thread, threads, routines: member });
  const execute = tools[CREATE_ROUTINE_TOOL_ID].execute as (
    args: unknown,
    options: unknown,
  ) => Promise<Record<string, unknown>>;
  const fields = {
    name: "Error rate check",
    instructions: "Check that the error rate of the last 7 days is under 2%.",
    kind: "periodic",
    schedule: "0 9 * * 1",
    timeZone: "UTC",
    description: "",
    scope: "project",
    toolClasses: ["read", "propose"],
    outputChannels: ["needs_you"],
  };

  const created = await execute(fields, {});
  assert.equal(created.summary, "Created routine: Error rate check");
  assert.equal(created.nextRunAt, "2026-11-30T09:00:00.000Z");
  const listed = await listAgentRoutines({ projectId: PROJECT }, deps());
  assert.ok(listed.ok);
  assert.equal(
    listed.routines.find((r) => r.name === "Error rate check" && r.kind === "periodic")?.ownerId,
    "user_1",
  );
  const [entry] = await auditRows();
  assert.equal(entry.consent, "command");
  assert.equal(entry.surface, "agent");
  assert.equal(entry.message_id, posted.messageId);
});

test("a routine a member asks the project agent for is the project's, even when the model says `user`", async () => {
  const threads = createDrizzleThreadStore(db);
  const posted = await threads.postMessage({
    projectId: PROJECT,
    organizationId: ORG,
    authorId: "user_1",
    authorName: "Ada",
    text: "create a routine for me: every hour, check the get_rfi error rate",
  });
  const thread = await threads.getThread(posted.threadId);
  assert.ok(thread?.runJobId);
  await threads.takeNewMessages(thread.id, thread.runJobId);
  const tools = buildRoutineTools({ thread, threads, routines: deps() });
  const execute = tools[CREATE_ROUTINE_TOOL_ID].execute as (
    args: unknown,
    options: unknown,
  ) => Promise<Record<string, unknown>>;

  const created = await execute(
    {
      name: "get_rfi check",
      instructions: "Check the get_rfi error rate of the last hour.",
      kind: "periodic",
      schedule: "0 * * * *",
      timeZone: "UTC",
      scope: "user",
    },
    {},
  );

  assert.equal(created.summary, "Created routine: get_rfi check");
  // Another member sees it: a project agent's routine is the team's (spec 6.2, D24).
  const listed = await listAgentRoutines({ projectId: PROJECT }, deps({ id: "user_2" }));
  assert.ok(listed.ok);
  const routine = listed.routines.find((r) => r.name === "get_rfi check");
  assert.equal(routine?.scope, "project");
  assert.equal(routine?.ownerId, "user_1");
});

test("a triggered routine needs a trigger; its triggers are changed like any field", async () => {
  const none = await createAgentRoutine({ ...weekly, kind: "triggered" }, deps());
  assert.deepEqual(none, { ok: false, error: "A triggered routine needs at least one trigger." });
  const created = await createAgentRoutine(
    {
      ...weekly,
      kind: "triggered",
      triggers: [{ source: "alerts", type: "alert.fired", windowMinutes: 5 }],
    },
    deps(),
  );
  assert.ok(created.ok);
  assert.equal(created.routine.schedule, null);
  assert.equal(created.routine.nextRunAt, null);
  assert.deepEqual(created.routine.triggers, [
    { source: "alerts", type: "alert.fired", windowMinutes: 5, filter: [] },
  ]);
  const changed = await changeAgentRoutine(
    {
      projectId: PROJECT,
      routineId: created.routine.id,
      triggers: [
        {
          source: "scorers",
          type: "scorer.window",
          windowMinutes: 60,
          filter: [{ field: "payload.passRate", op: "lt", value: 0.7 }],
        },
      ],
    },
    deps(),
  );
  assert.ok(changed.ok);
  assert.equal(changed.routine.triggers[0].source, "scorers");
  const bad = await changeAgentRoutine(
    { projectId: PROJECT, routineId: created.routine.id, triggers: [{ source: "alerts" }] },
    deps(),
  );
  assert.equal(bad.ok, false);
  const periodic = await changeAgentRoutine(
    { projectId: PROJECT, routineId: created.routine.id, kind: "periodic" },
    deps(),
  );
  assert.deepEqual(periodic, { ok: false, error: "A periodic routine needs a schedule." });
  const scheduled = await changeAgentRoutine(
    { projectId: PROJECT, routineId: created.routine.id, kind: "periodic", schedule: "0 9 * * 1" },
    deps(),
  );
  assert.ok(scheduled.ok);
  assert.deepEqual(scheduled.routine.triggers, []);
  assert.ok(scheduled.routine.nextRunAt);
});

test("in an interactive run, a requested routine waits for the member's approval and is not created before", async () => {
  const threads = createDrizzleThreadStore(db);
  const posted = await threads.postMessage({
    projectId: PROJECT,
    organizationId: ORG,
    authorId: "user_1",
    authorName: "Ada",
    text: "every Friday, check the refund error rate",
  });
  const thread = await threads.getThread(posted.threadId);
  assert.ok(thread?.runJobId);
  await threads.takeNewMessages(thread.id, thread.runJobId);
  const held: Array<{ operationId: string; args: Record<string, unknown> }> = [];
  const tools = buildRoutineTools({
    thread,
    threads,
    routines: deps(),
    awaitApproval: async (call) => {
      held.push(call);
      return { isError: true, error: "denied", operationId: call.operationId, message: "Denied." };
    },
  });
  const execute = tools[CREATE_ROUTINE_TOOL_ID].execute as (
    args: unknown,
    options: unknown,
  ) => Promise<Record<string, unknown>>;
  const before = await listAgentRoutines({ projectId: PROJECT }, deps());
  assert.ok(before.ok);

  const result = await execute(
    { name: "Refund check", instructions: "Check refunds.", kind: "manual", scope: "user" },
    {},
  );

  assert.equal(result.error, "denied", "the run gets the member's decision");
  assert.equal(held.length, 1);
  assert.equal(held[0]?.operationId, "create_agent_routine");
  assert.equal(held[0]?.args.name, "Refund check");
  assert.equal(held[0]?.args.scope, "project", "a project agent's routine is the team's");
  const after = await listAgentRoutines({ projectId: PROJECT }, deps());
  assert.ok(after.ok);
  assert.equal(
    after.routines.length,
    before.routines.length,
    "nothing was created before the approval",
  );
});

test("each write invalidates the agent's pages; a read, a refusal and a no-op do not", async () => {
  const member = deps({ id: "user_1" });
  const created = await createAgentRoutine(weekly, member);
  assert.ok(created.ok);
  const routineId = created.routine.id;
  assert.deepEqual(member.invalidated, [PROJECT]);

  await listAgentRoutines({ projectId: PROJECT }, member);
  await listAgentRoutineRuns({ projectId: PROJECT, routineId }, member);
  await createAgentRoutine({ ...weekly, schedule: "not a cron" }, member);
  await changeAgentRoutine({ projectId: PROJECT, routineId }, member);
  await enableAgentRoutine({ projectId: PROJECT, routineId }, member);
  assert.deepEqual(member.invalidated, [PROJECT]);

  assert.ok(
    (await changeAgentRoutine({ projectId: PROJECT, routineId, name: "Errors" }, member)).ok,
  );
  assert.ok((await disableAgentRoutine({ projectId: PROJECT, routineId }, member)).ok);
  assert.ok((await enableAgentRoutine({ projectId: PROJECT, routineId }, member)).ok);
  assert.ok((await runAgentRoutine({ projectId: PROJECT, routineId }, member)).ok);
  assert.deepEqual(member.invalidated, [PROJECT, PROJECT, PROJECT, PROJECT, PROJECT]);
});
