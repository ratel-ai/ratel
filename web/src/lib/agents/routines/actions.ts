import type { AuditEntryInput, AuditStore, AuditSurface } from "@/lib/agents/audit/store";
import {
  type AgentAccessDeps,
  type AgentSubject,
  authorizeAgent,
} from "@/lib/agents/threads/actions";
import { parseProjectUuid } from "@/lib/console/scope/cookie";
import { checkSchedule } from "./schedule";
import type { NewRoutine, RoutineChange, RoutineStore } from "./store";
import {
  type Routine,
  type RoutineFields,
  type RoutineOrigin,
  type RoutineRun,
  routineFieldsSchema,
  routinePatchSchema,
} from "./types";

/**
 * What members, coding agents and the agent do with routines (spec 6, D24), on the console and on
 * MCP: list them, create one, change one, enable or disable (pause) one, run one now, and read its
 * run history. Every member manages the project's routines; a `user` routine is its member's only;
 * only an organization admin changes or disables a system routine. Each change writes an audit
 * entry with who made it, on which surface, and the routine before and after.
 */

export const RUN_HISTORY_LIMIT = 50;

export interface RoutineActionDeps extends AgentAccessDeps {
  store: RoutineStore;
  audit: Pick<AuditStore, "record">;
  /** Whether the member is an admin of the project's organization. */
  isAdmin(subject: { organizationId: string; actor: string }): Promise<boolean>;
  /** Start the run now where this process runs jobs; the worker takes it otherwise. */
  scheduleRun(projectId: string): void;
  /** A run's budget when the routine names none, in USD. */
  defaultBudgetUsd: number;
  surface: AuditSurface;
  /** Invalidates the pages that show the project's routines and runs, after a write. */
  invalidate(projectId: string): void;
  now(): Date;
}

export type RoutineResult = { ok: true; routine: Routine } | { ok: false; error: string };
export type RoutineListResult = { ok: true; routines: Routine[] } | { ok: false; error: string };
export type RoutineRunsResult =
  | { ok: true; routine: Routine; runs: RoutineRun[] }
  | { ok: false; error: string };
export type RoutineRunResult =
  | { ok: true; routine: Routine; runId: string; threadId: string }
  | { ok: false; error: string };

/** Who wrote a routine and how they consented, for the audit. */
export type RoutineAuthor = {
  subject: AgentSubject;
  origin: RoutineOrigin;
  /** `user`: a routine of the author's own User Agent (always scope `user`). */
  agent?: "user";
  consent: AuditEntryInput["consent"];
  threadId?: string;
  messageId?: string;
  cardId?: string;
};

const INVALID = { ok: false, error: "The routine request is invalid." } as const;
const MISSING = { ok: false, error: "This routine does not exist." } as const;
export const SYSTEM_ROUTINE_ADMIN_ONLY =
  "Only an organization admin can change or disable a system routine.";
const SYSTEM_ADMIN_ONLY = { ok: false, error: SYSTEM_ROUTINE_ADMIN_ONLY } as const;

/** The project's routines and the member's own. */
export async function listAgentRoutines(
  raw: unknown,
  deps: RoutineActionDeps,
): Promise<RoutineListResult> {
  const access = await authorizeAgent(record(raw).projectId, deps);
  if (!access.ok) return access;
  const { projectId, actor } = access.subject;
  return { ok: true, routines: await deps.store.list(projectId, actor) };
}

/**
 * A new routine, from the console or MCP. `agent`: the Project Agent creates it because a member
 * accepted its proposal card (the card's audit entry names who).
 */
export async function createAgentRoutine(
  raw: unknown,
  deps: RoutineActionDeps,
  origin: "user" | "agent" = "user",
): Promise<RoutineResult> {
  const input = record(raw);
  const access = await authorizeAgent(input.projectId, deps, { write: true });
  if (!access.ok) return access;
  const created = await writeNewRoutine(
    input,
    { subject: access.subject, origin, consent: origin === "agent" ? "proposal" : "member" },
    deps,
  );
  if (created.ok) deps.invalidate(access.subject.projectId);
  return created;
}

/**
 * Check and write a new routine, and its audit entry. The actions, the agent's tool for a member's
 * command in a thread, and an accepted proposal all create through here.
 */
export async function writeNewRoutine(
  raw: Record<string, unknown>,
  author: RoutineAuthor,
  deps: Pick<RoutineActionDeps, "store" | "audit" | "defaultBudgetUsd" | "surface" | "now">,
): Promise<RoutineResult> {
  const parsed = routineFieldsSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  const fields = normalized(parsed.data);
  const checked = checkFields(fields, deps.now());
  if (!checked.ok) return checked;
  const { subject } = author;
  if (author.origin === "agent" && fields.scope === "user") {
    return { ok: false, error: "The project agent makes project routines only." };
  }
  if (author.agent === "user" && fields.scope !== "user") {
    return { ok: false, error: "Your own agent's routines are yours only: use scope user." };
  }
  const routine: NewRoutine = {
    ...fields,
    ...(author.agent === "user" ? { agent: "user" as const } : {}),
    budgetUsd: fields.budgetUsd ?? deps.defaultBudgetUsd,
    projectId: subject.projectId,
    organizationId: subject.organizationId,
    origin: author.origin,
    ownerId: subject.actor,
    ownerName: subject.name,
    userId: fields.scope === "user" ? subject.actor : null,
  };
  const created = await deps.store.create(routine, deps.now());
  await audit(deps, author, "create_agent_routine", { ...fields }, null, created);
  return { ok: true, routine: created };
}

/** Change a routine's fields. */
export async function changeAgentRoutine(
  raw: unknown,
  deps: RoutineActionDeps,
): Promise<RoutineResult> {
  const input = record(raw);
  const found = await editable(input, deps);
  if (!found.ok) return found;
  const parsed = routinePatchSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  const patch: RoutineChange = Object.fromEntries(
    Object.entries(parsed.data).filter(([, value]) => value !== undefined),
  );
  if (Object.keys(patch).length === 0) return { ok: false, error: "Change at least one field." };
  const { routine, subject } = found;
  if (routine.origin === "system" && !(await deps.isAdmin(subject))) return SYSTEM_ADMIN_ONLY;
  if (patch.scope !== undefined && patch.scope !== routine.scope) {
    return { ok: false, error: "A routine keeps its scope. Create a new one instead." };
  }
  const merged = normalized({ ...routine, ...patch });
  const checked = checkFields(merged, deps.now());
  if (!checked.ok) return checked;
  const change: RoutineChange = {
    ...patch,
    schedule: merged.schedule,
    ...(patch.kind !== undefined || patch.triggers !== undefined
      ? { triggers: merged.triggers }
      : {}),
  };
  const changed = await deps.store.update(routine.id, change, deps.now());
  if (!changed) return MISSING;
  await audit(
    deps,
    { subject, origin: "user", consent: "member" },
    "change_agent_routine",
    { routineId: routine.id, ...patch },
    routine,
    changed,
  );
  deps.invalidate(routine.projectId);
  return { ok: true, routine: changed };
}

/** Turn a paused routine on again: it runs at its next slot. */
export function enableAgentRoutine(raw: unknown, deps: RoutineActionDeps): Promise<RoutineResult> {
  return setEnabled(record(raw), true, deps);
}

/** Pause a routine: it keeps its runs and does not run on its schedule. */
export function disableAgentRoutine(raw: unknown, deps: RoutineActionDeps): Promise<RoutineResult> {
  return setEnabled(record(raw), false, deps);
}

/** Run a routine now, also a paused one: a member's run is their choice. */
export async function runAgentRoutine(
  raw: unknown,
  deps: RoutineActionDeps,
): Promise<RoutineRunResult> {
  const input = record(raw);
  const found = await editable(input, deps);
  if (!found.ok) return found;
  const { routine, subject } = found;
  const started = await deps.store.startRun(
    routine,
    { trigger: "manual", requestedBy: subject.actor },
    deps.now(),
  );
  if (!started) return { ok: false, error: "The run did not start. Try again." };
  deps.scheduleRun(routine.projectId);
  await audit(
    deps,
    { subject, origin: "user", consent: "member" },
    "run_agent_routine",
    { routineId: routine.id },
    null,
    { runId: started.runId, threadId: started.threadId },
  );
  deps.invalidate(routine.projectId);
  return { ok: true, routine, runId: started.runId, threadId: started.threadId };
}

/** A routine with its runs, the newest first. */
export async function listAgentRoutineRuns(
  raw: unknown,
  deps: RoutineActionDeps,
): Promise<RoutineRunsResult> {
  const input = record(raw);
  const access = await authorizeAgent(input.projectId, deps);
  if (!access.ok) return access;
  const routine = await visibleRoutine(input.routineId, access.subject, deps);
  if (!routine) return MISSING;
  const limit =
    typeof input.limit === "number" && input.limit > 0
      ? Math.min(Math.floor(input.limit), RUN_HISTORY_LIMIT)
      : RUN_HISTORY_LIMIT;
  return { ok: true, routine, runs: await deps.store.listRuns(routine.id, limit) };
}

/** Enable or disable a routine; only an admin disables a system routine. */
async function setEnabled(
  input: Record<string, unknown>,
  enabled: boolean,
  deps: RoutineActionDeps,
): Promise<RoutineResult> {
  const found = await editable(input, deps);
  if (!found.ok) return found;
  const { routine, subject } = found;
  if (!enabled && routine.origin === "system" && !(await deps.isAdmin(subject))) {
    return SYSTEM_ADMIN_ONLY;
  }
  if (routine.enabled === enabled) return { ok: true, routine };
  const changed = await deps.store.update(routine.id, { enabled }, deps.now());
  if (!changed) return MISSING;
  await audit(
    deps,
    { subject, origin: "user", consent: "member" },
    enabled ? "enable_agent_routine" : "disable_agent_routine",
    { routineId: routine.id },
    routine,
    changed,
  );
  deps.invalidate(routine.projectId);
  return { ok: true, routine: changed };
}

/** A routine the member may change: authorized to write, and the routine visible to them. */
async function editable(
  input: Record<string, unknown>,
  deps: RoutineActionDeps,
): Promise<{ ok: true; routine: Routine; subject: AgentSubject } | { ok: false; error: string }> {
  const access = await authorizeAgent(input.projectId, deps, { write: true });
  if (!access.ok) return access;
  const routine = await visibleRoutine(input.routineId, access.subject, deps);
  return routine ? { ok: true, routine, subject: access.subject } : MISSING;
}

/** The project's routine, or the member's own `user` routine; null for any other. */
async function visibleRoutine(
  rawId: unknown,
  subject: AgentSubject,
  deps: Pick<RoutineActionDeps, "store">,
): Promise<Routine | null> {
  const routineId = typeof rawId === "string" ? parseProjectUuid(rawId) : null;
  if (!routineId) return null;
  const routine = await deps.store.get(routineId);
  if (!routine || routine.projectId !== subject.projectId) return null;
  if (routine.scope === "user" && routine.userId !== subject.actor) return null;
  return routine;
}

/** A `periodic` routine has a valid schedule, a `triggered` one at least one trigger. */
function checkFields(
  fields: Pick<RoutineFields, "kind" | "schedule" | "timeZone" | "triggers">,
  now: Date,
): { ok: true } | { ok: false; error: string } {
  if (fields.kind === "triggered") {
    return fields.triggers.length > 0
      ? { ok: true }
      : { ok: false, error: "A triggered routine needs at least one trigger." };
  }
  if (fields.kind !== "periodic") return { ok: true };
  if (!fields.schedule) return { ok: false, error: "A periodic routine needs a schedule." };
  return checkSchedule(fields.schedule, fields.timeZone, now);
}

/** The schedule only for a `periodic` routine, the triggers only for a `triggered` one. */
function normalized<T extends Pick<RoutineFields, "kind" | "schedule" | "triggers">>(fields: T): T {
  return {
    ...fields,
    schedule: fields.kind === "periodic" ? fields.schedule || null : null,
    triggers: fields.kind === "triggered" ? fields.triggers : [],
  };
}

async function audit(
  deps: Pick<RoutineActionDeps, "audit" | "surface">,
  author: RoutineAuthor,
  operationId: string,
  params: Record<string, unknown>,
  before: unknown,
  after: unknown,
): Promise<void> {
  const { subject } = author;
  await deps.audit.record({
    projectId: subject.projectId,
    organizationId: subject.organizationId,
    agent: "project",
    approverId: subject.actor,
    approverName: subject.name,
    surface: deps.surface,
    consent: author.consent,
    ...(author.cardId ? { cardId: author.cardId } : {}),
    ...(author.threadId ? { threadId: author.threadId } : {}),
    ...(author.messageId ? { messageId: author.messageId } : {}),
    operationId,
    params,
    before: before ?? null,
    after: after ?? null,
    outcome: "ok",
  });
}

function firstIssue(error: { issues: { path: PropertyKey[]; message: string }[] }): string {
  const issue = error.issues[0];
  if (!issue) return INVALID.error;
  const field = issue.path.map(String).join(".");
  return field ? `${field}: ${issue.message}` : issue.message;
}

function record(raw: unknown): Record<string, unknown> {
  return typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
}
