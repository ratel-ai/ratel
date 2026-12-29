import { and, asc, desc, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { cache } from "react";
import { isApiKeyExpired } from "@/lib/platform/api-keys";
import {
  type ApiKeyExpiredReporter,
  reportApiKeyExpired,
} from "@/lib/platform/api-keys-observability";
import { telemetryProjectDeletes } from "@/lib/platform/clickhouse/schema";
import { clickHouseWritesEnabled } from "@/lib/platform/clickhouse/write";
import { getDb } from "@/lib/platform/db/client";
import {
  type ApiKey,
  apiKeys,
  type NewApiKey,
  type NewProject,
  type Project,
  projects,
} from "@/lib/platform/projects/schema";

/** Projects and their API keys (owned port of the upstream query hub). */

export type ProjectLookupDb = Pick<ReturnType<typeof getDb>, "select">;
export type ProjectWriteDb = Pick<ReturnType<typeof getDb>, "insert">;
export type ProjectSettingsDb = Pick<ReturnType<typeof getDb>, "update">;
export type ApiKeyDb = Pick<ReturnType<typeof getDb>, "select" | "insert" | "update">;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A project id as it arrives from a URL or a cookie: a lowercase uuid, or null. */
export function parseProjectUuid(value: string | null | undefined): string | null {
  return value && UUID.test(value) ? value.toLowerCase() : null;
}

/** Resolve a globally unique project uuid before checking organization access. */
export async function getProjectById(id: string, db?: ProjectLookupDb): Promise<Project | null> {
  const projectId = parseProjectUuid(id);
  if (!projectId) return null;
  return db ? selectProjectById(projectId, db) : getProjectByIdCached(projectId);
}

const getProjectByIdCached = cache((projectId: string) => selectProjectById(projectId, getDb()));

async function selectProjectById(projectId: string, db: ProjectLookupDb): Promise<Project | null> {
  const [row] = await db.select().from(projects).where(eq(projects.id, projectId)).limit(1);
  return row ?? null;
}

/** The organization of each of these projects that exists, by the id as it was given, in one read. */
export async function organizationsOfProjects(
  ids: readonly string[],
  db: ProjectLookupDb = getDb(),
): Promise<Map<string, string>> {
  const asked = ids.flatMap((id) => {
    const projectId = parseProjectUuid(id);
    return projectId ? [{ id, projectId }] : [];
  });
  if (asked.length === 0) return new Map();
  const rows = await db
    .select({ id: projects.id, organizationId: projects.organizationId })
    .from(projects)
    .where(
      inArray(
        projects.id,
        asked.map(({ projectId }) => projectId),
      ),
    );
  const owners = new Map(rows.map((row) => [row.id, row.organizationId]));
  return new Map(
    asked.flatMap(({ id, projectId }) => {
      const owner = owners.get(projectId);
      return owner ? [[id, owner] as const] : [];
    }),
  );
}

export async function createProject(
  input: NewProject,
  db: ProjectWriteDb = getDb(),
): Promise<Project> {
  const [row] = await db.insert(projects).values(input).returning();
  return row;
}

/** Update a project's human-facing name without changing its stable slug. */
export async function updateProjectName(
  projectId: string,
  name: string,
  db: ProjectSettingsDb = getDb(),
): Promise<void> {
  await db.update(projects).set({ name }).where(eq(projects.id, projectId));
}

/** One project by slug within an organization: the authorization check every project action runs. */
export async function getProjectBySlug(
  organizationId: string,
  slug: string,
): Promise<Project | null> {
  const [row] = await getDb()
    .select()
    .from(projects)
    .where(and(eq(projects.organizationId, organizationId), eq(projects.slug, slug)))
    .limit(1);
  return row ?? null;
}

/** An organization's projects, oldest first. */
export async function listProjectsForOrganization(
  organizationId: string,
  db: ProjectLookupDb = getDb(),
): Promise<Project[]> {
  return db
    .select()
    .from(projects)
    .where(eq(projects.organizationId, organizationId))
    .orderBy(asc(projects.createdAt));
}

/**
 * The projects of several organizations in one read, oldest first: the shell's projects across
 * every organization the reader belongs to (upstream reads them one organization at a time).
 */
export async function listProjectsForOrganizations(
  organizationIds: readonly string[],
  db: ProjectLookupDb = getDb(),
): Promise<Project[]> {
  if (organizationIds.length === 0) return [];
  return db
    .select()
    .from(projects)
    .where(inArray(projects.organizationId, [...organizationIds]))
    .orderBy(asc(projects.createdAt));
}

/**
 * Permanently delete a project; its keys and telemetry cascade. With a ClickHouse URL its
 * ClickHouse rows are queued for deletion in the same transaction (ADR-0025).
 */
export async function deleteProject(id: string): Promise<void> {
  await getDb().transaction(async (tx) => {
    if (clickHouseWritesEnabled()) {
      await tx.insert(telemetryProjectDeletes).values({ projectId: id }).onConflictDoNothing();
    }
    await tx.delete(projects).where(eq(projects.id, id));
  });
}

/* API keys */

/** Keys that have not yet reached their expiry. Null expiry = never expires. */
function unexpired(now: Date) {
  return or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, now));
}

export async function createApiKey(input: NewApiKey, db: ApiKeyDb = getDb()): Promise<ApiKey> {
  const [row] = await db.insert(apiKeys).values(input).returning();
  return row;
}

/** Every unrevoked key a project holds, newest first; expired ones stay listed as expired. */
export async function listApiKeysForProject(
  projectId: string,
  db: ApiKeyDb = getDb(),
): Promise<ApiKey[]> {
  return db
    .select()
    .from(apiKeys)
    .where(and(eq(apiKeys.projectId, projectId), isNull(apiKeys.revokedAt)))
    .orderBy(desc(apiKeys.createdAt));
}

/** One of a project's keys, by id: the ownership check before a revoke. */
export async function findApiKeyForProject(
  projectId: string,
  keyId: string,
  db: ApiKeyDb = getDb(),
): Promise<ApiKey | null> {
  if (!UUID.test(keyId)) return null;
  const [row] = await db
    .select()
    .from(apiKeys)
    .where(and(eq(apiKeys.id, keyId), eq(apiKeys.projectId, projectId)))
    .limit(1);
  return row ?? null;
}

/**
 * The project's primary (newest usable) key — what the Settings page reveals
 * and what the quickstart snippets embed. Expired and revoked keys are skipped:
 * presenting one as the project's key would hand out a credential that no
 * longer authenticates. A Full key wins over a newer scoped one (RC-585), so a
 * snippet never embeds an ingest-only key that cannot do what it shows.
 * Returns null if the project has no usable key.
 */
export async function getPrimaryApiKeyForProject(
  projectId: string,
  db: ApiKeyDb = getDb(),
): Promise<ApiKey | null> {
  const [row] = await db
    .select()
    .from(apiKeys)
    .where(and(eq(apiKeys.projectId, projectId), isNull(apiKeys.revokedAt), unexpired(new Date())))
    .orderBy(desc(sql`${apiKeys.scopes} @> '{*}'::text[]`), desc(apiKeys.createdAt))
    .limit(1);
  return row ?? null;
}

export async function revokeApiKey(id: string, db: ApiKeyDb = getDb()): Promise<void> {
  await db.update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.id, id));
}

/**
 * Look up a usable key by its hash: the auth step every API-key surface shares. Revoked keys
 * are filtered in SQL; expiry is decided here so the rejected key is in hand to report.
 */
export async function findActiveApiKeyByHash(
  hash: string,
  reportExpired: ApiKeyExpiredReporter = reportApiKeyExpired,
  db: ApiKeyDb = getDb(),
): Promise<ApiKey | null> {
  const [row] = await db
    .select()
    .from(apiKeys)
    .where(and(eq(apiKeys.keyHash, hash), isNull(apiKeys.revokedAt)))
    .limit(1);
  if (!row) return null;
  if (isApiKeyExpired(row)) {
    try {
      await reportExpired(row);
    } catch {
      // Already logged by the reporter; the rejection stands either way.
    }
    return null;
  }
  return row;
}

export async function touchApiKey(id: string): Promise<void> {
  await getDb().update(apiKeys).set({ lastUsedAt: new Date() }).where(eq(apiKeys.id, id));
}

/**
 * Moves the key's last use forward to `at`, never back. `first`: the key had no use before, which
 * only one call finds.
 */
export async function touchApiKeyAt(
  id: string,
  at: Date,
  db: Pick<ReturnType<typeof getDb>, "update"> = getDb(),
): Promise<{ first: boolean }> {
  const first = await db
    .update(apiKeys)
    .set({ lastUsedAt: at })
    .where(and(eq(apiKeys.id, id), isNull(apiKeys.lastUsedAt)))
    .returning({ id: apiKeys.id });
  if (first.length > 0) return { first: true };
  await db
    .update(apiKeys)
    .set({ lastUsedAt: at })
    .where(and(eq(apiKeys.id, id), lt(apiKeys.lastUsedAt, at)));
  return { first: false };
}
