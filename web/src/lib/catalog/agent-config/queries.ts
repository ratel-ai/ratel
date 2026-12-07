import { and, asc, desc, eq, ne, sql } from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";
import { isUniqueViolation } from "@/lib/platform/db/errors";
import type { AgentConfigStatus, ModelSettings } from "./domain";
import {
  type ModelConfig,
  modelConfigs,
  type NewModelConfig,
  type NewPrompt,
  type Prompt,
  prompts,
} from "./schema";
import { type Revision, toWireModel, toWirePrompt, type WireModel, type WirePrompt } from "./wire";

/**
 * Reads and writes of a project's prompts and models (ADR-0019). Every helper takes an optional
 * `db`, so the PGlite integration test runs the real functions; production passes nothing. A
 * write that fails says why (`not_found`, `version_conflict`, `name_conflict`), never throws for
 * those, so the console routes and the MCP operations map it the same way.
 */

export type AgentConfigDb = Pick<ReturnType<typeof getDb>, "select" | "insert" | "update">;

export type MutationFailure = "not_found" | "version_conflict" | "name_conflict";
export type MutationResult<T> = { ok: true; row: T } | { ok: false; reason: MutationFailure };

/** The most rows a list returns: a project's live items are capped below this (`MAX_LIVE_ITEMS`). */
const LIST_LIMIT = 1000;

export interface ListFilter {
  status?: AgentConfigStatus;
}

export interface PromptPatch {
  name?: string;
  description?: string;
  text?: string;
}

export interface ModelPatch {
  name?: string;
  description?: string;
  provider?: string;
  model?: string;
  settings?: ModelSettings;
}

/* — Prompts ————————————————————————————————————————————————————————————————— */

export async function listPrompts(
  projectId: string,
  filter: ListFilter = {},
  db: AgentConfigDb = getDb(),
): Promise<Prompt[]> {
  return db
    .select()
    .from(prompts)
    .where(
      and(
        eq(prompts.projectId, projectId),
        filter.status ? eq(prompts.status, filter.status) : undefined,
      ),
    )
    .orderBy(desc(prompts.updatedAt))
    .limit(LIST_LIMIT);
}

export async function getPrompt(
  projectId: string,
  id: string,
  db: AgentConfigDb = getDb(),
): Promise<Prompt | null> {
  const [row] = await db
    .select()
    .from(prompts)
    .where(and(eq(prompts.projectId, projectId), eq(prompts.id, id)))
    .limit(1);
  return row ?? null;
}

export async function countLivePrompts(
  projectId: string,
  db: AgentConfigDb = getDb(),
): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(prompts)
    .where(and(eq(prompts.projectId, projectId), ne(prompts.status, "archived")));
  return row?.n ?? 0;
}

export async function createPrompt(
  input: NewPrompt,
  db: AgentConfigDb = getDb(),
): Promise<MutationResult<Prompt>> {
  return nameGuarded(async () => {
    const [row] = await db
      .insert(prompts)
      .values({ ...input, publishedAt: input.status === "published" ? new Date() : null })
      .returning();
    return { ok: true, row };
  });
}

export async function updatePrompt(
  projectId: string,
  id: string,
  expectedVersion: number | undefined,
  patch: PromptPatch,
  db: AgentConfigDb = getDb(),
): Promise<MutationResult<Prompt>> {
  const conds = [eq(prompts.projectId, projectId), eq(prompts.id, id)];
  if (expectedVersion != null) conds.push(eq(prompts.version, expectedVersion));
  return nameGuarded(async () => {
    const [row] = await db
      .update(prompts)
      .set({ ...patch, version: sql`${prompts.version} + 1`, updatedAt: new Date() })
      .where(and(...conds))
      .returning();
    if (row) return { ok: true, row };
    return {
      ok: false,
      reason: (await getPrompt(projectId, id, db)) ? "version_conflict" : "not_found",
    };
  });
}

export async function setPromptStatus(
  projectId: string,
  id: string,
  status: AgentConfigStatus,
  opts: { expectedVersion?: number } = {},
  db: AgentConfigDb = getDb(),
): Promise<MutationResult<Prompt>> {
  const current = await getPrompt(projectId, id, db);
  if (!current) return { ok: false, reason: "not_found" };
  const guard = opts.expectedVersion ?? current.version;
  if (current.version !== guard) return { ok: false, reason: "version_conflict" };
  const now = new Date();
  return nameGuarded(async () => {
    const [row] = await db
      .update(prompts)
      .set({
        status,
        version: sql`${prompts.version} + 1`,
        updatedAt: now,
        ...(status === "published" ? { publishedAt: now } : {}),
      })
      .where(and(eq(prompts.projectId, projectId), eq(prompts.id, id), eq(prompts.version, guard)))
      .returning();
    // Lost the race between the read and the guarded update.
    return row ? { ok: true, row } : { ok: false, reason: "version_conflict" };
  });
}

/* — Models —————————————————————————————————————————————————————————————————— */

export async function listModels(
  projectId: string,
  filter: ListFilter = {},
  db: AgentConfigDb = getDb(),
): Promise<ModelConfig[]> {
  return db
    .select()
    .from(modelConfigs)
    .where(
      and(
        eq(modelConfigs.projectId, projectId),
        filter.status ? eq(modelConfigs.status, filter.status) : undefined,
      ),
    )
    .orderBy(desc(modelConfigs.updatedAt))
    .limit(LIST_LIMIT);
}

export async function getModel(
  projectId: string,
  id: string,
  db: AgentConfigDb = getDb(),
): Promise<ModelConfig | null> {
  const [row] = await db
    .select()
    .from(modelConfigs)
    .where(and(eq(modelConfigs.projectId, projectId), eq(modelConfigs.id, id)))
    .limit(1);
  return row ?? null;
}

export async function countLiveModels(
  projectId: string,
  db: AgentConfigDb = getDb(),
): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(modelConfigs)
    .where(and(eq(modelConfigs.projectId, projectId), ne(modelConfigs.status, "archived")));
  return row?.n ?? 0;
}

export async function createModel(
  input: NewModelConfig,
  db: AgentConfigDb = getDb(),
): Promise<MutationResult<ModelConfig>> {
  return nameGuarded(async () => {
    const [row] = await db
      .insert(modelConfigs)
      .values({ ...input, publishedAt: input.status === "published" ? new Date() : null })
      .returning();
    return { ok: true, row };
  });
}

export async function updateModel(
  projectId: string,
  id: string,
  expectedVersion: number | undefined,
  patch: ModelPatch,
  db: AgentConfigDb = getDb(),
): Promise<MutationResult<ModelConfig>> {
  const conds = [eq(modelConfigs.projectId, projectId), eq(modelConfigs.id, id)];
  if (expectedVersion != null) conds.push(eq(modelConfigs.version, expectedVersion));
  return nameGuarded(async () => {
    const [row] = await db
      .update(modelConfigs)
      .set({ ...patch, version: sql`${modelConfigs.version} + 1`, updatedAt: new Date() })
      .where(and(...conds))
      .returning();
    if (row) return { ok: true, row };
    return {
      ok: false,
      reason: (await getModel(projectId, id, db)) ? "version_conflict" : "not_found",
    };
  });
}

export async function setModelStatus(
  projectId: string,
  id: string,
  status: AgentConfigStatus,
  opts: { expectedVersion?: number } = {},
  db: AgentConfigDb = getDb(),
): Promise<MutationResult<ModelConfig>> {
  const current = await getModel(projectId, id, db);
  if (!current) return { ok: false, reason: "not_found" };
  const guard = opts.expectedVersion ?? current.version;
  if (current.version !== guard) return { ok: false, reason: "version_conflict" };
  const now = new Date();
  return nameGuarded(async () => {
    const [row] = await db
      .update(modelConfigs)
      .set({
        status,
        version: sql`${modelConfigs.version} + 1`,
        updatedAt: now,
        ...(status === "published" ? { publishedAt: now } : {}),
      })
      .where(
        and(
          eq(modelConfigs.projectId, projectId),
          eq(modelConfigs.id, id),
          eq(modelConfigs.version, guard),
        ),
      )
      .returning();
    return row ? { ok: true, row } : { ok: false, reason: "version_conflict" };
  });
}

/* — The published config ————————————————————————————————————————————————————— */

/** Each published row's kind, stored id and counter: all the config version needs, no text read. */
export async function publishedRevisions(
  projectId: string,
  db: AgentConfigDb = getDb(),
): Promise<Revision[]> {
  const [promptRows, modelRows] = await Promise.all([
    db
      .select({ id: prompts.id, version: prompts.version })
      .from(prompts)
      .where(and(eq(prompts.projectId, projectId), eq(prompts.status, "published"))),
    db
      .select({ id: modelConfigs.id, version: modelConfigs.version })
      .from(modelConfigs)
      .where(and(eq(modelConfigs.projectId, projectId), eq(modelConfigs.status, "published"))),
  ]);
  return [
    ...promptRows.map((row) => ({ kind: "prompt" as const, ...row })),
    ...modelRows.map((row) => ({ kind: "model" as const, ...row })),
  ];
}

/**
 * The published prompts and models in wire shape, each list ordered by name, with the revisions
 * of the very rows served, so the body and its version come from one read.
 */
export async function publishedConfig(
  projectId: string,
  db: AgentConfigDb = getDb(),
): Promise<{ prompts: WirePrompt[]; models: WireModel[]; revisions: Revision[] }> {
  const [promptRows, modelRows] = await Promise.all([
    db
      .select()
      .from(prompts)
      .where(and(eq(prompts.projectId, projectId), eq(prompts.status, "published")))
      .orderBy(asc(prompts.name)),
    db
      .select()
      .from(modelConfigs)
      .where(and(eq(modelConfigs.projectId, projectId), eq(modelConfigs.status, "published")))
      .orderBy(asc(modelConfigs.name)),
  ]);
  return {
    prompts: promptRows.map(toWirePrompt),
    models: modelRows.map(toWireModel),
    revisions: [
      ...promptRows.map((row) => ({ kind: "prompt" as const, id: row.id, version: row.version })),
      ...modelRows.map((row) => ({ kind: "model" as const, id: row.id, version: row.version })),
    ],
  };
}

/** A duplicate live name is the caller's to fix (409), not a server error. */
async function nameGuarded<T>(write: () => Promise<MutationResult<T>>): Promise<MutationResult<T>> {
  try {
    return await write();
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, reason: "name_conflict" };
    throw error;
  }
}
