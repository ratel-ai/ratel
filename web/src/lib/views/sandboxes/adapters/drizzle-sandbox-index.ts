import { and, desc, eq, not, notLike, type SQL, sql } from "drizzle-orm";
import type { getDb } from "@/lib/platform/db/client";
import { SERVER_NAMES } from "../domain/server-image";
import type { SandboxIndex } from "../ports/sandbox-index";
import { sandboxes, sandboxRuns, sandboxVersions } from "../schema";
import { toVersion } from "./drizzle-version-store";
import { ONLY_BY_ID } from "./only-by-id";

type Db = Pick<ReturnType<typeof getDb>, "select" | "selectDistinctOn">;

export function createDrizzleSandboxIndex(db: Db): SandboxIndex {
  return {
    async list(projectId) {
      const newestOfEach = (where?: SQL) =>
        db
          .selectDistinctOn([sandboxVersions.sandboxId], {
            version: sandboxVersions,
            name: sandboxes.name,
          })
          .from(sandboxVersions)
          .innerJoin(sandboxes, eq(sandboxes.id, sandboxVersions.sandboxId))
          .where(
            and(
              eq(sandboxVersions.projectId, projectId),
              notLike(sandboxes.name, SERVER_NAMES),
              where,
            ),
          )
          .orderBy(sandboxVersions.sandboxId, desc(sandboxVersions.createdAt));
      const [newest, merged, counts, lastRuns] = await Promise.all([
        newestOfEach(),
        newestOfEach(not(ONLY_BY_ID)),
        db
          .select({ sandboxId: sandboxVersions.sandboxId, count: sql<number>`count(*)::int` })
          .from(sandboxVersions)
          .where(eq(sandboxVersions.projectId, projectId))
          .groupBy(sandboxVersions.sandboxId),
        db
          .select({
            sandboxId: sandboxVersions.sandboxId,
            at: sql<Date>`max(${sandboxRuns.createdAt})`.mapWith(sandboxRuns.createdAt),
          })
          .from(sandboxRuns)
          .innerJoin(sandboxVersions, eq(sandboxVersions.id, sandboxRuns.versionId))
          .where(eq(sandboxRuns.projectId, projectId))
          .groupBy(sandboxVersions.sandboxId),
      ]);
      const mergedOf = new Map(merged.map((row) => [row.version.sandboxId, row]));
      const countOf = new Map(counts.map((row) => [row.sandboxId, row.count]));
      const lastRunOf = new Map(lastRuns.map((row) => [row.sandboxId, row.at]));
      return newest
        .map(({ version, name }) => {
          const other = mergedOf.get(version.sandboxId);
          const onlyById = other?.version.id !== version.id;
          return { version, name, other: onlyById ? other : undefined, onlyById };
        })
        .map(({ version, name, other, onlyById }) => ({
          name,
          newest: { ...toVersion(version, name), onlyById },
          newestMerged: other ? toVersion(other.version, name) : null,
          versions: countOf.get(version.sandboxId) ?? 1,
          lastRunAt: lastRunOf.get(version.sandboxId) ?? null,
        }))
        .sort((a, b) => b.newest.createdAt.getTime() - a.newest.createdAt.getTime());
    },
  };
}
