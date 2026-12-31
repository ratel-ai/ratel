import { and, desc, eq, gte, like, not, notLike, sql } from "drizzle-orm";
import type { getDb } from "@/lib/platform/db/client";
import { buildOriginOf, type VersionOrigin } from "../domain/origin";
import { SERVER_NAMES } from "../domain/server-image";
import type { SandboxVersion, VersionStatus } from "../domain/version";
import type { VersionStore } from "../ports/version-store";
import { sandboxes, sandboxVersions } from "../schema";
import { ONLY_BY_ID } from "./only-by-id";

type Db = Pick<ReturnType<typeof getDb>, "select" | "selectDistinctOn" | "update" | "transaction">;

/**
 * The origin that the build which made a version recorded (`sandbox_builds`, by its foreign key
 * `sandbox_version_id`, in the same project): the fallback for a version whose push recorded none,
 * such as a version from before the origin columns. Never looked up from the commit. The table
 * belongs to `repositories/builder`, so it is named here, not imported.
 */
const BUILD_ORIGIN = sql<VersionOrigin | null>`(
  select json_build_object(
    'branch', b.branch, 'pullRequest', b.pull_request, 'pullRequestTitle', b.pull_request_title)
  from sandbox_builds b
  where b.project_id = ${sandboxVersions.projectId} and b.sandbox_version_id = ${sandboxVersions.id}
  order by b.created_at desc
  limit 1)`;

/** What each read of a version selects. */
const READ = {
  version: sandboxVersions,
  name: sandboxes.name,
  buildOrigin: BUILD_ORIGIN,
  onlyById: ONLY_BY_ID,
};

/**
 * The versions of the sandboxes of a project. With `of: "mcp_servers"`, the versions of the images
 * of its MCP servers instead (`domain/server-image.ts`): no read gives both.
 */
export function createDrizzleVersionStore(
  db: Db,
  of: "sandboxes" | "mcp_servers" = "sandboxes",
): VersionStore {
  const owned =
    of === "sandboxes" ? notLike(sandboxes.name, SERVER_NAMES) : like(sandboxes.name, SERVER_NAMES);
  return {
    create(input, check) {
      return db.transaction(async (tx) => {
        // One push of a project at a time, so the count below is right.
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`sandbox_versions:${input.projectId}`}, 0))`,
        );
        const [row] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(sandboxVersions)
          .where(
            and(
              eq(sandboxVersions.projectId, input.projectId),
              gte(sandboxVersions.createdAt, sql`date_trunc('day', now(), 'UTC')`),
            ),
          );
        const checked = await check(row?.count ?? 0);
        if (!checked.ok) return checked;

        const { name } = input.config;
        const origin = input.origin ?? (await originOfBuildKey(tx, input));
        await tx
          .insert(sandboxes)
          .values({ projectId: input.projectId, name })
          .onConflictDoNothing();
        const [sandbox] = await tx
          .select({ id: sandboxes.id })
          .from(sandboxes)
          .where(and(eq(sandboxes.projectId, input.projectId), eq(sandboxes.name, name)));
        if (!sandbox) throw new Error("the sandbox row is missing");
        const [version] = await tx
          .insert(sandboxVersions)
          .values({
            projectId: input.projectId,
            sandboxId: sandbox.id,
            config: input.config,
            imageDigest: input.image?.digest ?? null,
            imagePlatform: input.image?.platform ?? null,
            source: input.source ?? "push",
            gitCommit: input.git?.commit ?? null,
            gitDirty: input.git?.dirty ?? null,
            gitBranch: origin?.branch ?? null,
            gitPullRequest: origin?.pullRequest ?? null,
            gitPullRequestTitle: origin?.pullRequestTitle ?? null,
            bundleSha256: input.bundle.sha256,
            bundleBytes: input.bundle.bytes,
            apiKeyId: input.apiKeyId,
          })
          .returning();
        if (!version) throw new Error("the version row is missing");
        return { ok: true as const, version: toVersion(version, name) };
      });
    },

    async get(projectId, versionId) {
      const [row] = await db
        .select(READ)
        .from(sandboxVersions)
        .innerJoin(sandboxes, eq(sandboxes.id, sandboxVersions.sandboxId))
        .where(
          and(eq(sandboxVersions.projectId, projectId), eq(sandboxVersions.id, versionId), owned),
        );
      return row ? readVersion(row) : null;
    },

    async list(projectId, limit, options = {}) {
      const rows = await db
        .select(READ)
        .from(sandboxVersions)
        .innerJoin(sandboxes, eq(sandboxes.id, sandboxVersions.sandboxId))
        .where(
          and(
            eq(sandboxVersions.projectId, projectId),
            owned,
            options.sandboxName === undefined ? undefined : eq(sandboxes.name, options.sandboxName),
          ),
        )
        .orderBy(desc(sandboxVersions.createdAt))
        .limit(limit);
      const found = rows.map(readVersion);
      if (!options.newestReadyOfEach || rows.length < limit) return found;
      const ready = await db
        .selectDistinctOn([sandboxVersions.sandboxId], READ)
        .from(sandboxVersions)
        .innerJoin(sandboxes, eq(sandboxes.id, sandboxVersions.sandboxId))
        .where(
          and(
            eq(sandboxVersions.projectId, projectId),
            owned,
            options.sandboxName === undefined ? undefined : eq(sandboxes.name, options.sandboxName),
            eq(sandboxVersions.status, "ready"),
          ),
        )
        .orderBy(sandboxVersions.sandboxId, ONLY_BY_ID, desc(sandboxVersions.createdAt));
      const known = new Set(found.map(({ id }) => id));
      const older = ready
        .map(readVersion)
        .filter(({ id }) => !known.has(id))
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      return [...found, ...older];
    },

    async newestReady(projectId, name) {
      const [row] = await db
        .select(READ)
        .from(sandboxVersions)
        .innerJoin(sandboxes, eq(sandboxes.id, sandboxVersions.sandboxId))
        .where(
          and(
            eq(sandboxVersions.projectId, projectId),
            eq(sandboxes.name, name),
            owned,
            eq(sandboxVersions.status, "ready"),
            not(ONLY_BY_ID),
          ),
        )
        .orderBy(desc(sandboxVersions.createdAt))
        .limit(1);
      return row ? readVersion(row) : null;
    },

    async markUploaded(projectId, versionId) {
      const rows = await db
        .update(sandboxVersions)
        .set({ status: "uploaded" })
        .where(
          and(
            eq(sandboxVersions.projectId, projectId),
            eq(sandboxVersions.id, versionId),
            eq(sandboxVersions.status, "uploading"),
          ),
        )
        .returning({ id: sandboxVersions.id });
      return rows.length > 0;
    },
  };
}

function readVersion(row: {
  version: typeof sandboxVersions.$inferSelect;
  name: string;
  buildOrigin: VersionOrigin | null;
  onlyById: boolean;
}): SandboxVersion {
  return { ...toVersion(row.version, row.name, row.buildOrigin), onlyById: row.onlyById };
}

export function toVersion(
  row: typeof sandboxVersions.$inferSelect,
  name: string,
  buildOrigin: VersionOrigin | null = null,
): SandboxVersion {
  return {
    id: row.id,
    projectId: row.projectId,
    sandboxId: row.sandboxId,
    name,
    config: row.config,
    image: row.imageDigest ? { digest: row.imageDigest, platform: row.imagePlatform } : null,
    git: row.gitCommit === null ? null : { commit: row.gitCommit, dirty: row.gitDirty ?? false },
    origin:
      row.gitBranch === null && row.gitPullRequest === null
        ? buildOrigin && buildOriginOf(buildOrigin)
        : {
            branch: row.gitBranch,
            pullRequest: row.gitPullRequest,
            pullRequestTitle: row.gitPullRequestTitle,
          },
    bundle: { sha256: row.bundleSha256, bytes: row.bundleBytes },
    source: row.source,
    status: row.status as VersionStatus,
    reason: row.reason,
    imageRef: row.imageRef,
    smoke: row.smoke,
    buildLog: row.buildLog,
    buildStartedAt: row.buildStartedAt,
    createdAt: row.createdAt,
  };
}

/**
 * The origin of the build that a push is for, by the key that the core made for this build only.
 * The version keeps it at once: the build names its version only when the builder ended.
 */
async function originOfBuildKey(
  db: Pick<Db, "select">,
  { projectId, apiKeyId }: { projectId: string; apiKeyId: string | null },
): Promise<VersionOrigin | null> {
  if (!apiKeyId) return null;
  const [build] = await db
    .select({
      branch: sql<string | null>`b.branch`,
      pullRequest: sql<number | null>`b.pull_request`,
      pullRequestTitle: sql<string | null>`b.pull_request_title`,
    })
    .from(sql`sandbox_builds b`)
    .where(sql`b.project_id = ${projectId} and b.build_key_id = ${apiKeyId}`)
    .limit(1);
  return build ? buildOriginOf(build) : null;
}
