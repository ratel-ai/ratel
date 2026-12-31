import { and, asc, desc, eq, inArray, isNull, not, or, type SQL, sql } from "drizzle-orm";
import type { getDb } from "@/lib/platform/db/client";
import { declaredSecrets } from "../domain/declared-secrets";
import { isServerName } from "../domain/server-image";
import type { SecretStore } from "../ports/secret-store";
import { sandboxes, sandboxSecrets, sandboxVersions } from "../schema";
import { ONLY_BY_ID } from "./only-by-id";

type Db = Pick<ReturnType<typeof getDb>, "select" | "insert" | "delete">;

export function createDrizzleSecretStore(db: Db): SecretStore {
  return {
    list(projectId, sandboxName = null) {
      return db
        .select({ name: sandboxSecrets.name, updatedAt: sandboxSecrets.updatedAt })
        .from(sandboxSecrets)
        .where(and(eq(sandboxSecrets.projectId, projectId), atLevel(sandboxName)))
        .orderBy(asc(sandboxSecrets.name));
    },

    async set(projectId, name, sealedValue, updatedBy, sandboxName = null) {
      const change = { sealedValue, updatedBy, updatedAt: new Date() };
      // Each level has its own partial unique index, so the conflict names the index of the level.
      const conflict =
        sandboxName === null
          ? {
              target: [sandboxSecrets.projectId, sandboxSecrets.name],
              targetWhere: sql`${sandboxSecrets.sandboxName} is null`,
            }
          : {
              target: [sandboxSecrets.projectId, sandboxSecrets.sandboxName, sandboxSecrets.name],
              targetWhere: sql`${sandboxSecrets.sandboxName} is not null`,
            };
      await db
        .insert(sandboxSecrets)
        .values({ projectId, sandboxName, name, ...change })
        .onConflictDoUpdate({ ...conflict, set: change });
    },

    async remove(projectId, name, sandboxName = null) {
      const rows = await db
        .delete(sandboxSecrets)
        .where(
          and(
            eq(sandboxSecrets.projectId, projectId),
            eq(sandboxSecrets.name, name),
            atLevel(sandboxName),
          ),
        )
        .returning({ name: sandboxSecrets.name });
      return rows.length > 0;
    },

    async readSealed(projectId, names, sandboxName = null) {
      if (names.length === 0) return [];
      const levels = sandboxName === null ? atLevel(null) : or(atLevel(null), atLevel(sandboxName));
      return db
        .select({
          name: sandboxSecrets.name,
          sandboxName: sandboxSecrets.sandboxName,
          sealedValue: sandboxSecrets.sealedValue,
        })
        .from(sandboxSecrets)
        .where(
          and(
            eq(sandboxSecrets.projectId, projectId),
            inArray(sandboxSecrets.name, [...names]),
            levels,
          ),
        );
    },
  };
}

function atLevel(sandboxName: string | null): SQL {
  return sandboxName === null
    ? isNull(sandboxSecrets.sandboxName)
    : eq(sandboxSecrets.sandboxName, sandboxName);
}

/**
 * The secret names of a sandbox, as its Secrets section lists them (`declaredSecrets`). Null: no
 * such sandbox.
 */
export function createDrizzleDeclaredSecrets(db: Pick<Db, "select">) {
  return async (projectId: string, sandboxName: string): Promise<string[] | null> => {
    // The secrets of an MCP server belong to its eval profile (`views/mcp-evals`).
    if (isServerName(sandboxName)) return null;
    const [sandbox] = await db
      .select({ id: sandboxes.id })
      .from(sandboxes)
      .where(and(eq(sandboxes.projectId, projectId), eq(sandboxes.name, sandboxName)))
      .limit(1);
    if (!sandbox) return null;
    const newest = (where?: SQL) =>
      db
        .select({
          config: sandboxVersions.config,
          onlyById: ONLY_BY_ID,
          createdAt: sandboxVersions.createdAt,
        })
        .from(sandboxVersions)
        // `ONLY_BY_ID` needs a join in a read that selects it.
        .innerJoin(sandboxes, eq(sandboxes.id, sandboxVersions.sandboxId))
        .where(and(eq(sandboxVersions.sandboxId, sandbox.id), where))
        .orderBy(desc(sandboxVersions.createdAt))
        .limit(1);
    const versions = (await Promise.all([newest(), newest(not(ONLY_BY_ID))])).flat();
    return declaredSecrets(versions);
  };
}
