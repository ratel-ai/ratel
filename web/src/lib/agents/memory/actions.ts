import type { AuditStore, AuditSurface } from "@/lib/agents/audit/store";
import {
  type AgentAccessDeps,
  type AgentSubject,
  authorizeAgent,
} from "@/lib/agents/threads/actions";
import { parseProjectUuid } from "@/lib/console/scope/cookie";
import { SIGNAL_CONFIDENCE } from "./domain";
import { selectRelevant } from "./recall";
import type { MemoryChange, MemoryStore } from "./store";
import { type MemoryItem, memoryFieldsSchema, memoryPatchSchema } from "./types";

/**
 * What members and coding agents do with the agents' memory (spec 7, D23), on the console and on
 * MCP: list it (optionally only the items relevant to a query), save an item, change one, delete
 * one. Every member sees and changes the project's items; a `user` item is its member's only, and
 * nobody else sees it. Each change of a project item writes an audit entry with the item before
 * and after.
 */

export interface MemoryActionDeps extends AgentAccessDeps {
  store: MemoryStore;
  audit: Pick<AuditStore, "record">;
  surface: AuditSurface;
  /** Invalidates the pages that show the project's memory, after a write. */
  invalidate(projectId: string): void;
  now(): Date;
}

export type MemoryResult = { ok: true; item: MemoryItem } | { ok: false; error: string };
export type MemoryListResult = { ok: true; items: MemoryItem[] } | { ok: false; error: string };

const MISSING = { ok: false, error: "This memory item does not exist." } as const;
const MAX_QUERY_LIMIT = 50;

/** The project's live items and the member's own; with `query`, only the relevant ones. */
export async function listAgentMemory(
  raw: unknown,
  deps: MemoryActionDeps,
): Promise<MemoryListResult> {
  const input = record(raw);
  const access = await authorizeAgent(input.projectId, deps);
  if (!access.ok) return access;
  const { projectId, actor } = access.subject;
  const all = await deps.store.list(projectId, actor, deps.now());
  const scoped =
    input.scope === "project" || input.scope === "user"
      ? all.filter((item) => item.scope === input.scope)
      : all;
  if (typeof input.query !== "string" || input.query.trim() === "") {
    return { ok: true, items: scoped };
  }
  const limit =
    typeof input.limit === "number" && input.limit > 0
      ? Math.min(Math.floor(input.limit), MAX_QUERY_LIMIT)
      : 10;
  return { ok: true, items: await selectRelevant(scoped, input.query, limit) };
}

/** A new item that a member writes: the project's, or their own. */
export async function saveAgentMemory(raw: unknown, deps: MemoryActionDeps): Promise<MemoryResult> {
  const input = record(raw);
  const access = await authorizeAgent(input.projectId, deps, { write: true });
  if (!access.ok) return access;
  const parsed = memoryFieldsSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  const { subject } = access;
  const { scope, content } = parsed.data;
  const item = await deps.store.create(
    {
      projectId: subject.projectId,
      organizationId: subject.organizationId,
      scope,
      userId: scope === "user" ? subject.actor : null,
      kind: "fact",
      content,
      source: "user",
      sourceId: null,
      findingKey: null,
      signal: null,
      confidence: SIGNAL_CONFIDENCE.member,
      authorId: subject.actor,
      authorName: subject.name,
      expiresAt: null,
    },
    deps.now(),
  );
  await audit(deps, subject, "save_agent_memory", { scope, content }, null, item);
  deps.invalidate(subject.projectId);
  return { ok: true, item };
}

/** Change an item's content or end. */
export async function changeAgentMemory(
  raw: unknown,
  deps: MemoryActionDeps,
): Promise<MemoryResult> {
  const input = record(raw);
  const found = await editable(input, deps);
  if (!found.ok) return found;
  const parsed = memoryPatchSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  const change: MemoryChange = {
    ...(parsed.data.content !== undefined ? { content: parsed.data.content } : {}),
    ...(parsed.data.expiresAt !== undefined
      ? { expiresAt: parsed.data.expiresAt === null ? null : new Date(parsed.data.expiresAt) }
      : {}),
  };
  if (Object.keys(change).length === 0)
    return { ok: false, error: "Change the content or the end." };
  const { item, subject } = found;
  const changed = await deps.store.update(item.id, change, deps.now());
  if (!changed) return MISSING;
  await audit(
    deps,
    subject,
    "change_agent_memory",
    { itemId: item.id, ...parsed.data },
    item,
    changed,
  );
  deps.invalidate(subject.projectId);
  return { ok: true, item: changed };
}

/** Delete an item: the agent forgets it. */
export async function deleteAgentMemory(
  raw: unknown,
  deps: MemoryActionDeps,
): Promise<MemoryResult> {
  const found = await editable(record(raw), deps);
  if (!found.ok) return found;
  const { item, subject } = found;
  if (!(await deps.store.remove(item.id))) return MISSING;
  await audit(deps, subject, "delete_agent_memory", { itemId: item.id }, item, null);
  deps.invalidate(subject.projectId);
  return { ok: true, item };
}

/** An item the member may change: a project item, or their own `user` item. */
async function editable(
  input: Record<string, unknown>,
  deps: MemoryActionDeps,
): Promise<{ ok: true; item: MemoryItem; subject: AgentSubject } | { ok: false; error: string }> {
  const access = await authorizeAgent(input.projectId, deps, { write: true });
  if (!access.ok) return access;
  const itemId = typeof input.itemId === "string" ? parseProjectUuid(input.itemId) : null;
  const item = itemId ? await deps.store.get(itemId) : null;
  const { subject } = access;
  if (!item || item.projectId !== subject.projectId) return MISSING;
  if (item.scope === "user" && item.userId !== subject.actor) return MISSING;
  return { ok: true, item, subject };
}

/** A project item's change is audited; a member's own item is theirs alone. */
async function audit(
  deps: Pick<MemoryActionDeps, "audit" | "surface">,
  subject: AgentSubject,
  operationId: string,
  params: Record<string, unknown>,
  before: MemoryItem | null,
  after: MemoryItem | null,
): Promise<void> {
  if ((before ?? after)?.scope !== "project") return;
  await deps.audit.record({
    projectId: subject.projectId,
    organizationId: subject.organizationId,
    agent: "project",
    approverId: subject.actor,
    approverName: subject.name,
    surface: deps.surface,
    consent: "member",
    operationId,
    params,
    before,
    after,
    outcome: "ok",
  });
}

function firstIssue(error: { issues: { path: PropertyKey[]; message: string }[] }): string {
  const issue = error.issues[0];
  if (!issue) return "The memory request is invalid.";
  const field = issue.path.map(String).join(".");
  return field ? `${field}: ${issue.message}` : issue.message;
}

function record(raw: unknown): Record<string, unknown> {
  return typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
}
