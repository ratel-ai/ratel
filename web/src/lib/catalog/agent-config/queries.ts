import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";
import { isUniqueViolation } from "@/lib/platform/db/errors";
import type { AgentConfigStatus, ModelSettings } from "./domain";
import {
  type ModelConfig,
  modelConfigs,
  type NewModelConfig,
  type NewPrompt,
  type Prompt,
  type PromptVersion,
  prompts,
  promptVersions,
} from "./schema";
import { type Revision, toWireModel, toWirePrompt, type WireModel, type WirePrompt } from "./wire";

/**
 * Reads and writes of a project's prompts and models (ADR-0019). Every helper takes an optional
 * `db`, so the PGlite integration test runs the real functions; production passes nothing. A
 * write that fails says why (`not_found`, `version_conflict`, `name_conflict`), never throws for
 * those, so the console routes and the MCP operations map it the same way.
 */

export type AgentConfigDb = Pick<
  ReturnType<typeof getDb>,
  "select" | "insert" | "update" | "transaction"
>;

type Tx = Parameters<Parameters<AgentConfigDb["transaction"]>[0]>[0];

/**
 * `stale_base`: a candidate made from a version that is no longer the live one (RTL-2303). Its
 * change was drafted on other text, so it is redrafted, never published over the new text.
 */
export type MutationFailure = "not_found" | "version_conflict" | "name_conflict" | "stale_base";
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
  return nameGuarded(() =>
    db.transaction(async (tx) => {
      const [row] = await tx
        .insert(prompts)
        .values({ ...input, publishedAt: input.status === "published" ? new Date() : null })
        .returning();
      await keepVersion(tx, row, "create");
      return { ok: true as const, row };
    }),
  );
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
  const result = await nameGuarded(() =>
    db.transaction(async (tx): Promise<MutationResult<Prompt>> => {
      const [row] = await tx
        .update(prompts)
        .set({ ...patch, version: sql`${prompts.version} + 1`, updatedAt: new Date() })
        .where(and(...conds))
        .returning();
      if (!row) return { ok: false, reason: "not_found" };
      await keepVersion(tx, row, "edit");
      return { ok: true, row };
    }),
  );
  if (result.ok || result.reason !== "not_found") return result;
  return {
    ok: false,
    reason: (await getPrompt(projectId, id, db)) ? "version_conflict" : "not_found",
  };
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
  return nameGuarded(() =>
    db.transaction(async (tx): Promise<MutationResult<Prompt>> => {
      const [row] = await tx
        .update(prompts)
        .set({
          status,
          version: sql`${prompts.version} + 1`,
          updatedAt: now,
          ...(status === "published" ? { publishedAt: now } : {}),
        })
        .where(
          and(eq(prompts.projectId, projectId), eq(prompts.id, id), eq(prompts.version, guard)),
        )
        .returning();
      // Lost the race between the read and the guarded update.
      if (!row) return { ok: false, reason: "version_conflict" };
      await keepVersion(tx, row, status === "archived" ? "archive" : "publish");
      return { ok: true, row };
    }),
  );
}

/* — Prompt versions (RTL-2303) ——————————————————————————————————————————————————— */

export type VersionSource = "create" | "edit" | "publish" | "archive" | "restore" | "proposal";

/** The most history rows one read returns. */
const VERSIONS_LIMIT = 200;

/** A prompt's versions and its candidates, newest first (a candidate by its creation time). */
export async function listPromptVersions(
  projectId: string,
  promptId: string,
  db: AgentConfigDb = getDb(),
): Promise<PromptVersion[]> {
  return db
    .select()
    .from(promptVersions)
    .where(and(eq(promptVersions.projectId, projectId), eq(promptVersions.promptId, promptId)))
    .orderBy(desc(promptVersions.createdAt), sql`${promptVersions.version} desc nulls first`)
    .limit(VERSIONS_LIMIT);
}

/** One history row of a project's prompt, by its id. */
export async function getPromptVersion(
  projectId: string,
  versionId: string,
  db: AgentConfigDb = getDb(),
): Promise<PromptVersion | null> {
  const [row] = await db
    .select()
    .from(promptVersions)
    .where(and(eq(promptVersions.projectId, projectId), eq(promptVersions.id, versionId)))
    .limit(1);
  return row ?? null;
}

/**
 * The versions (not the candidates) of the given prompts, oldest first: what a run's time is
 * matched against to know which version was live then (`liveVersionAt`).
 */
export async function promptTimelines(
  projectId: string,
  promptIds: readonly string[],
  db: AgentConfigDb = getDb(),
): Promise<PromptVersion[]> {
  if (promptIds.length === 0) return [];
  return db
    .select()
    .from(promptVersions)
    .where(
      and(
        eq(promptVersions.projectId, projectId),
        inArray(promptVersions.promptId, [...promptIds]),
        isNotNull(promptVersions.version),
      ),
    )
    .orderBy(asc(promptVersions.promptId), asc(promptVersions.version));
}

/** The most stored prompt texts that ingest compares a model call with, newest first. */
const MATCH_CANDIDATES_LIMIT = 500;

/**
 * The texts ingest compares each model call's system text with (RTL-2303,
 * `lib/ingest/prompt-match`): every version of the project's prompts that went live, and every
 * candidate, under the prompt's name now. Newest first, bounded.
 */
export async function promptMatchCandidates(
  projectId: string,
  db: AgentConfigDb = getDb(),
): Promise<
  {
    name: string;
    version: number | null;
    candidateId: string | null;
    text: string;
    createdAt: Date;
  }[]
> {
  const rows = await db
    .select({
      id: promptVersions.id,
      name: prompts.name,
      version: promptVersions.version,
      text: promptVersions.text,
      createdAt: promptVersions.createdAt,
    })
    .from(promptVersions)
    .innerJoin(prompts, eq(prompts.id, promptVersions.promptId))
    .where(
      and(
        eq(promptVersions.projectId, projectId),
        or(isNotNull(promptVersions.publishedAt), isNull(promptVersions.version)),
      ),
    )
    .orderBy(desc(promptVersions.createdAt))
    .limit(MATCH_CANDIDATES_LIMIT);
  return rows.map((row) => ({
    name: row.name,
    version: row.version,
    candidateId: row.version === null ? row.id : null,
    text: row.text,
    createdAt: row.createdAt,
  }));
}

/**
 * A candidate text for a prompt, made from one of its versions. It is not served: only
 * `publishPromptVersion` makes it live.
 */
export async function createPromptCandidate(
  projectId: string,
  promptId: string,
  input: { baseVersion: number; text: string; description?: string; createdBy?: string | null },
  db: AgentConfigDb = getDb(),
): Promise<MutationResult<PromptVersion>> {
  const [base] = await db
    .select()
    .from(promptVersions)
    .where(
      and(
        eq(promptVersions.projectId, projectId),
        eq(promptVersions.promptId, promptId),
        eq(promptVersions.version, input.baseVersion),
      ),
    )
    .limit(1);
  if (!base) return { ok: false, reason: "not_found" };
  const [row] = await db
    .insert(promptVersions)
    .values({
      projectId,
      promptId,
      version: null,
      baseVersion: input.baseVersion,
      name: base.name,
      description: input.description ?? base.description,
      text: input.text,
      status: null,
      source: "proposal",
      createdBy: input.createdBy ?? null,
    })
    .returning();
  return { ok: true, row };
}

/**
 * Publish one prompt version: a candidate (`candidateId`), or an older version again (`version`,
 * a restore). It is always an explicit act of a person: the live row gets the version's text and
 * description, the status `published` and the next counter, and the history keeps the new
 * version. `expectedVersion` guards the live row (compare-and-swap). A candidate publishes only on
 * the version it was made from (`stale_base` otherwise), and only once.
 */
export async function publishPromptVersion(
  projectId: string,
  promptId: string,
  input: {
    version?: number;
    candidateId?: string;
    expectedVersion?: number;
    actor: string | null;
  },
  db: AgentConfigDb = getDb(),
): Promise<MutationResult<Prompt>> {
  return nameGuarded(() =>
    db.transaction(async (tx): Promise<MutationResult<Prompt>> => {
      const [live] = await tx
        .select()
        .from(prompts)
        .where(and(eq(prompts.projectId, projectId), eq(prompts.id, promptId)))
        .for("update");
      if (!live) return { ok: false, reason: "not_found" };
      if (input.expectedVersion != null && input.expectedVersion !== live.version) {
        return { ok: false, reason: "version_conflict" };
      }
      const source = await sourceVersion(tx, live, input);
      if (!source) return { ok: false, reason: "not_found" };
      if (source.version === null && source.baseVersion !== live.version) {
        return { ok: false, reason: "stale_base" };
      }
      const now = new Date();
      const [row] = await tx
        .update(prompts)
        .set({
          text: source.text,
          description: source.description,
          status: "published",
          version: live.version + 1,
          updatedAt: now,
          publishedAt: now,
        })
        .where(and(eq(prompts.id, live.id), eq(prompts.version, live.version)))
        .returning();
      if (!row) return { ok: false, reason: "version_conflict" };
      if (source.version === null) {
        // The candidate's own row becomes the version it published: one row per version.
        await tx
          .update(promptVersions)
          // Dated by its publish: runs before it used the version it replaced.
          .set({
            version: row.version,
            status: row.status,
            name: row.name,
            createdAt: now,
            publishedAt: now,
          })
          .where(and(eq(promptVersions.id, source.id), isNull(promptVersions.version)));
      } else {
        await keepVersion(tx, row, "restore", { baseVersion: source.version, by: input.actor });
      }
      return { ok: true, row };
    }),
  );
}

/** The version a publish takes its text from: the candidate, or the older version. */
async function sourceVersion(
  tx: Tx,
  live: Prompt,
  input: { version?: number; candidateId?: string },
): Promise<PromptVersion | null> {
  const scope = and(
    eq(promptVersions.projectId, live.projectId),
    eq(promptVersions.promptId, live.id),
  );
  if (input.candidateId) {
    const [row] = await tx
      .select()
      .from(promptVersions)
      .where(and(scope, eq(promptVersions.id, input.candidateId), isNull(promptVersions.version)))
      .limit(1);
    return row ?? null;
  }
  if (input.version == null) return null;
  const [row] = await tx
    .select()
    .from(promptVersions)
    .where(and(scope, eq(promptVersions.version, input.version)))
    .limit(1);
  return row ?? null;
}

/** The history row of the version a write just made. */
async function keepVersion(
  tx: Tx,
  row: Prompt,
  source: VersionSource,
  options: { baseVersion?: number; by?: string | null } = {},
): Promise<void> {
  await tx.insert(promptVersions).values({
    projectId: row.projectId,
    promptId: row.id,
    version: row.version,
    baseVersion: options.baseVersion ?? null,
    name: row.name,
    description: row.description,
    text: row.text,
    status: row.status,
    source,
    createdBy: options.by ?? null,
    publishedAt: row.status === "published" ? (row.publishedAt ?? new Date()) : null,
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

/**
 * The pinned prompt versions of a sandbox run (RTL-2304), as the SDK gets them: each pin names a
 * prompt by its name and one of its history rows (a version or a candidate) by id. A pin resolves
 * only to a row of this project with that name; `missing` names each pin that does not. A
 * candidate keeps the version it was made from as its wire version.
 */
export async function pinnedPrompts(
  projectId: string,
  pins: Record<string, string>,
  db: AgentConfigDb = getDb(),
): Promise<
  | { ok: true; prompts: { versionId: string; prompt: WirePrompt }[] }
  | { ok: false; missing: string[] }
> {
  const ids = [...new Set(Object.values(pins))].filter((id) => UUID.test(id));
  const rows = ids.length
    ? await db
        .select()
        .from(promptVersions)
        .where(and(eq(promptVersions.projectId, projectId), inArray(promptVersions.id, ids)))
    : [];
  const byId = new Map(rows.map((row) => [row.id, row]));
  const missing: string[] = [];
  const served: { versionId: string; prompt: WirePrompt }[] = [];
  for (const [name, versionId] of Object.entries(pins)) {
    const row = byId.get(versionId);
    const version = row?.version ?? row?.baseVersion ?? null;
    if (!row || row.name !== name || version === null) {
      missing.push(name);
      continue;
    }
    served.push({ versionId, prompt: toWirePrompt({ ...row, version }) });
  }
  return missing.length ? { ok: false, missing } : { ok: true, prompts: served };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A duplicate live name is the caller's to fix (409), not a server error. */
async function nameGuarded<T>(write: () => Promise<MutationResult<T>>): Promise<MutationResult<T>> {
  try {
    return await write();
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, reason: "name_conflict" };
    throw error;
  }
}
