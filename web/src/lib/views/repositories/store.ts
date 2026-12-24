import { and, asc, desc, eq, gt, inArray, isNull, lt, ne, type SQL, sql } from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";
import { apiKeys, projects } from "@/lib/platform/projects/schema";
import {
  type CommitStatus,
  type GithubInstallationOfferRow,
  githubDeliveries,
  githubInstallationOffers,
  type OrganizationGithubInstallationRow,
  organizationGithubInstallations,
  type ProjectRepositoryRow,
  projectGithubInstallations,
  projectRepositories,
  type RepositoryCommitRow,
  repositoryCommits,
} from "./schema";

export type RepositoryDb = Pick<
  ReturnType<typeof getDb>,
  "select" | "insert" | "update" | "delete"
>;

/** How long a person may pick from the installations GitHub listed for them. */
export const INSTALLATION_OFFER_TTL_MS = 10 * 60_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type LinkInput = {
  projectId: string;
  repositoryId: number;
  fullName: string;
  installationId: number | null;
  defaultBranch: string;
  versionBranches?: string[];
  pullRequests?: boolean;
  configPath?: string;
  linkedBy: string;
};

/** Links a repository to a project, or updates the link it has (keeping when it was linked). */
export async function linkRepository(input: LinkInput, db: RepositoryDb = getDb()): Promise<void> {
  const values = {
    provider: "github",
    repositoryId: input.repositoryId,
    fullName: input.fullName,
    installationId: input.installationId,
    defaultBranch: input.defaultBranch,
    versionBranches: input.versionBranches ?? [],
    pullRequests: input.pullRequests ?? true,
    configPath: input.configPath ?? "ratel.yaml",
    linkedBy: input.linkedBy,
  };
  await db
    .insert(projectRepositories)
    .values({ projectId: input.projectId, ...values })
    .onConflictDoUpdate({
      target: [
        projectRepositories.projectId,
        projectRepositories.provider,
        projectRepositories.repositoryId,
      ],
      set: values,
    });
}

/**
 * Links a repository only while the project's organization holds it in its grant of the
 * installation; false otherwise. The grant row is locked (`for share`) until the link is written,
 * so a disconnect (`disconnectOrganizationInstallation`, which locks it `for update`) either runs
 * first, and this finds no grant, or waits, and then finds the link and refuses.
 */
export async function linkGrantedRepository(
  input: LinkInput,
  db: Pick<ReturnType<typeof getDb>, "transaction"> = getDb(),
): Promise<boolean> {
  if (input.installationId === null) return false;
  const installationId = input.installationId;
  return db.transaction(async (tx) => {
    const [grant] = await tx
      .select({ installationId: organizationGithubInstallations.installationId })
      .from(organizationGithubInstallations)
      .innerJoin(
        projects,
        eq(projects.organizationId, organizationGithubInstallations.organizationId),
      )
      .where(
        and(
          eq(projects.id, input.projectId),
          eq(organizationGithubInstallations.installationId, installationId),
          sql`${input.repositoryId} = any(${organizationGithubInstallations.repositoryIds})`,
        ),
      )
      .limit(1)
      .for("share", { of: organizationGithubInstallations });
    if (!grant) return false;
    await linkRepository(input, tx);
    return true;
  });
}

/**
 * Unlinks one repository and revokes its CI key, in one transaction. The delete returns the key
 * that the link names at that moment and locks the row: a CI key setup that runs at the same
 * time either stores its key first (the delete returns it, and it is revoked) or finds no link.
 * Its commits stay: they are the project's version history.
 */
export async function unlinkRepository(
  projectId: string,
  repositoryId: number,
  db: Pick<ReturnType<typeof getDb>, "transaction"> = getDb(),
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const removed = await tx
      .delete(projectRepositories)
      .where(
        and(
          eq(projectRepositories.projectId, projectId),
          eq(projectRepositories.provider, "github"),
          eq(projectRepositories.repositoryId, repositoryId),
        ),
      )
      .returning({ keyId: projectRepositories.ciApiKeyId });
    const keyIds = removed.flatMap(({ keyId }) => (keyId ? [keyId] : []));
    if (keyIds.length > 0)
      await tx
        .update(apiKeys)
        .set({ revokedAt: new Date() })
        .where(and(inArray(apiKeys.id, keyIds), isNull(apiKeys.revokedAt)));
    return removed.length > 0;
  });
}

/** A project's linked repositories, in the order they were linked. */
export async function listRepositoryLinks(
  projectId: string,
  db: RepositoryDb = getDb(),
): Promise<ProjectRepositoryRow[]> {
  return db
    .select()
    .from(projectRepositories)
    .where(eq(projectRepositories.projectId, projectId))
    .orderBy(asc(projectRepositories.linkedAt), asc(projectRepositories.repositoryId));
}

export type RepositoryLink = ProjectRepositoryRow & { organizationId: string };

/** Every project that links this GitHub repository, with its organization. */
export async function linksForRepository(
  repositoryId: number,
  db: RepositoryDb = getDb(),
): Promise<RepositoryLink[]> {
  const rows = await db
    .select({ link: projectRepositories, organizationId: projects.organizationId })
    .from(projectRepositories)
    .innerJoin(projects, eq(projects.id, projectRepositories.projectId))
    .where(
      and(
        eq(projectRepositories.provider, "github"),
        eq(projectRepositories.repositoryId, repositoryId),
      ),
    );
  return rows.map(({ link, organizationId }) => ({ ...link, organizationId }));
}

/**
 * The repository's default branch changed on GitHub: every project that links it now builds and
 * watches the new one. Returns the links it moved; one that already has that branch is left alone.
 */
export async function setDefaultBranch(
  repositoryId: number,
  branch: string,
  db: RepositoryDb = getDb(),
): Promise<Array<{ projectId: string; repositoryId: number }>> {
  return db
    .update(projectRepositories)
    .set({ defaultBranch: branch })
    .where(
      and(
        eq(projectRepositories.provider, "github"),
        eq(projectRepositories.repositoryId, repositoryId),
        ne(projectRepositories.defaultBranch, branch),
      ),
    )
    .returning({
      projectId: projectRepositories.projectId,
      repositoryId: projectRepositories.repositoryId,
    });
}

export type CommitInput = Pick<
  RepositoryCommitRow,
  | "projectId"
  | "repositoryId"
  | "sha"
  | "baseSha"
  | "branch"
  | "pullRequest"
  | "title"
  | "author"
  | "reason"
> & { status: CommitStatus };

/**
 * Records a commit once per project. A redelivery, or a pull request that names a commit a push
 * already recorded, changes nothing but the pull request number: never the status.
 */
export async function recordCommit(
  input: CommitInput,
  db: RepositoryDb = getDb(),
): Promise<{ id: string; created: boolean }> {
  const [inserted] = await db
    .insert(repositoryCommits)
    .values(input)
    .onConflictDoNothing()
    .returning({ id: repositoryCommits.id });
  if (inserted) return { id: inserted.id, created: true };

  const [existing] = await db
    .update(repositoryCommits)
    .set({
      pullRequest: sql`coalesce(${repositoryCommits.pullRequest}, ${input.pullRequest})`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(repositoryCommits.projectId, input.projectId),
        eq(repositoryCommits.repositoryId, input.repositoryId),
        eq(repositoryCommits.sha, input.sha),
      ),
    )
    .returning({ id: repositoryCommits.id });
  return { id: existing.id, created: false };
}

/** The builder's side: where a commit stands, and the version it built. */
export async function markCommit(
  id: string,
  change: { status: CommitStatus; reason?: string | null; sandboxVersionId?: string | null },
  db: RepositoryDb = getDb(),
): Promise<void> {
  await db
    .update(repositoryCommits)
    .set({ ...change, updatedAt: new Date() })
    .where(eq(repositoryCommits.id, id));
}

export async function listCommits(
  projectId: string,
  limit: number,
  db: RepositoryDb = getDb(),
): Promise<RepositoryCommitRow[]> {
  return db
    .select()
    .from(repositoryCommits)
    .where(eq(repositoryCommits.projectId, projectId))
    .orderBy(desc(repositoryCommits.receivedAt), desc(repositoryCommits.id))
    .limit(limit);
}

export type PushedCommitInput = Omit<CommitInput, "status" | "reason"> & {
  sandboxVersionId: string;
  /** `push` (`ratel push --ci`, the default) or `ratel_build` (`Build on Ratel`). */
  source?: "push" | "ratel_build";
  diff: string | null;
  diffTruncated: boolean;
};

/**
 * Records a commit `ratel push` built in the customer's CI, with its version and diff. A row the
 * webhook already made for the same commit becomes this one: the push is what built it.
 */
export async function recordPushedCommit(
  input: PushedCommitInput,
  db: RepositoryDb = getDb(),
): Promise<{ id: string }> {
  const pushed = {
    sandboxVersionId: input.sandboxVersionId,
    diff: input.diff,
    diffTruncated: input.diffTruncated,
    source: input.source ?? "push",
    status: "building",
    reason: null,
  };
  const [row] = await db
    .insert(repositoryCommits)
    .values({ ...input, ...pushed })
    .onConflictDoUpdate({
      target: [repositoryCommits.projectId, repositoryCommits.repositoryId, repositoryCommits.sha],
      set: {
        ...pushed,
        pullRequest: sql`coalesce(excluded.pull_request, ${repositoryCommits.pullRequest})`,
        baseSha: sql`coalesce(excluded.base_sha, ${repositoryCommits.baseSha})`,
        updatedAt: new Date(),
      },
    })
    .returning({ id: repositoryCommits.id });
  return { id: row.id };
}

/** Marks a webhook delivery as handled. False when Ratel already handled that delivery id. */
export async function claimDelivery(
  deliveryId: string,
  event: string,
  db: RepositoryDb = getDb(),
): Promise<boolean> {
  const rows = await db
    .insert(githubDeliveries)
    .values({ deliveryId, event })
    .onConflictDoNothing()
    .returning({ deliveryId: githubDeliveries.deliveryId });
  return rows.length > 0;
}

/** Forgets a claimed delivery whose handling failed, so that a redelivery runs again. */
export async function releaseDelivery(
  deliveryId: string,
  db: RepositoryDb = getDb(),
): Promise<void> {
  await db.delete(githubDeliveries).where(eq(githubDeliveries.deliveryId, deliveryId));
}

/**
 * Connects an installation to an organization, or adds to its connection: each project of the
 * organization may then link the repositories it holds. The repositories are the ones the person
 * can push to (`userInstallations`), so they join both `repository_ids` and
 * `push_repository_ids`. A second connection (another member, or the same one later) only adds
 * repositories: a member with less access never takes away what another member connected.
 */
export async function grantOrganizationInstallation(
  input: {
    organizationId: string;
    installationId: number;
    account: string;
    repositoryIds: number[];
    grantedBy: string;
  },
  db: RepositoryDb = getDb(),
): Promise<void> {
  const ids = [...new Set(input.repositoryIds)].sort((a, b) => a - b);
  const table = organizationGithubInstallations;
  await db
    .insert(table)
    .values({
      organizationId: input.organizationId,
      installationId: input.installationId,
      account: input.account,
      repositoryIds: ids,
      pushRepositoryIds: ids,
      grantedBy: input.grantedBy,
    })
    .onConflictDoUpdate({
      target: [table.organizationId, table.installationId],
      set: {
        account: input.account,
        repositoryIds: sql`array(select distinct r from unnest(${table.repositoryIds} || excluded.repository_ids) r order by r)`,
        pushRepositoryIds: sql`array(select distinct r from unnest(${table.pushRepositoryIds} || excluded.push_repository_ids) r order by r)`,
        grantedBy: input.grantedBy,
      },
    });
}

/** The installations an organization connected, in the order they were connected. */
export async function organizationInstallations(
  organizationId: string,
  db: RepositoryDb = getDb(),
): Promise<OrganizationGithubInstallationRow[]> {
  return db
    .select()
    .from(organizationGithubInstallations)
    .where(eq(organizationGithubInstallations.organizationId, organizationId))
    .orderBy(
      asc(organizationGithubInstallations.grantedAt),
      asc(organizationGithubInstallations.installationId),
    );
}

/** The organization of a project, or null for an unknown project. */
export async function projectOrganizationId(
  projectId: string,
  db: RepositoryDb = getDb(),
): Promise<string | null> {
  if (!UUID.test(projectId)) return null;
  const [row] = await db
    .select({ organizationId: projects.organizationId })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  return row?.organizationId ?? null;
}

/** The installations a project may link from: the ones its organization connected. */
export async function projectInstallations(
  projectId: string,
  db: RepositoryDb = getDb(),
): Promise<OrganizationGithubInstallationRow[]> {
  const rows = await db
    .select({ grant: organizationGithubInstallations })
    .from(organizationGithubInstallations)
    .innerJoin(
      projects,
      eq(projects.organizationId, organizationGithubInstallations.organizationId),
    )
    .where(eq(projects.id, projectId))
    .orderBy(
      asc(organizationGithubInstallations.grantedAt),
      asc(organizationGithubInstallations.installationId),
    );
  return rows.map(({ grant }) => grant);
}

export type DisconnectResult =
  | { ok: true }
  | { ok: false; reason: "not_found" }
  /** Projects of the organization still link repositories through it: their names. */
  | { ok: false; reason: "linked"; projects: string[] };

/**
 * Takes an installation away from an organization, only while no project of the organization
 * links a repository through it. The grant row is locked (`for update`) first, so a link written
 * at the same time (`linkGrantedRepository`, which locks it `for share`) is either seen here, and
 * the disconnect refuses, or finds no grant. Disconnecting never unlinks.
 */
export async function disconnectOrganizationInstallation(
  organizationId: string,
  installationId: number,
  db: Pick<ReturnType<typeof getDb>, "transaction"> = getDb(),
): Promise<DisconnectResult> {
  const grantOf = and(
    eq(organizationGithubInstallations.organizationId, organizationId),
    eq(organizationGithubInstallations.installationId, installationId),
  );
  return db.transaction(async (tx) => {
    const [grant] = await tx
      .select({ installationId: organizationGithubInstallations.installationId })
      .from(organizationGithubInstallations)
      .where(grantOf)
      .limit(1)
      .for("update");
    if (!grant) return { ok: false, reason: "not_found" } as const;
    const linked = await tx
      .select({ name: projects.name })
      .from(projectRepositories)
      .innerJoin(projects, eq(projects.id, projectRepositories.projectId))
      .where(
        and(
          eq(projects.organizationId, organizationId),
          eq(projectRepositories.installationId, installationId),
        ),
      )
      .orderBy(asc(projects.name));
    if (linked.length > 0) {
      return {
        ok: false,
        reason: "linked",
        projects: [...new Set(linked.map(({ name }) => name))],
      } as const;
    }
    await tx.delete(organizationGithubInstallations).where(grantOf);
    return { ok: true } as const;
  });
}

/** Keeps the installations GitHub listed for a person, for 10 minutes; returns the offer's id. */
export async function saveInstallationOffer(
  input: {
    userId: string;
    organizationId: string;
    projectId: string;
    installations: Array<{ id: number; account: string; repositoryIds: number[] }>;
  },
  db: RepositoryDb = getDb(),
  now: Date = new Date(),
): Promise<string> {
  await db.delete(githubInstallationOffers).where(lt(githubInstallationOffers.expiresAt, now));
  const [row] = await db
    .insert(githubInstallationOffers)
    .values({
      ...input,
      installations: input.installations.map(({ id, account, repositoryIds }) => ({
        id,
        account,
        repositoryIds,
      })),
      expiresAt: new Date(now.getTime() + INSTALLATION_OFFER_TTL_MS),
    })
    .returning({ id: githubInstallationOffers.id });
  return row.id;
}

/** The person's offer while it lives; null for another person's, an expired or a bad id. */
export async function findInstallationOffer(
  offerId: string,
  userId: string,
  now: Date = new Date(),
  db: RepositoryDb = getDb(),
): Promise<GithubInstallationOfferRow | null> {
  if (!UUID.test(offerId)) return null;
  const [row] = await db
    .select()
    .from(githubInstallationOffers)
    .where(
      and(
        eq(githubInstallationOffers.id, offerId),
        eq(githubInstallationOffers.userId, userId),
        gt(githubInstallationOffers.expiresAt, now),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * The installation is gone (deleted or suspended): every organization loses it and every link
 * made through it. Returns the links it removed.
 */
export async function revokeInstallation(
  installationId: number,
  db: RepositoryDb = getDb(),
): Promise<Array<{ projectId: string; repositoryId: number }>> {
  await db
    .delete(organizationGithubInstallations)
    .where(eq(organizationGithubInstallations.installationId, installationId));
  await db
    .delete(projectGithubInstallations)
    .where(eq(projectGithubInstallations.installationId, installationId));
  const where = eq(projectRepositories.installationId, installationId);
  await revokeCiKeys(where, db);
  return db.delete(projectRepositories).where(where).returning({
    projectId: projectRepositories.projectId,
    repositoryId: projectRepositories.repositoryId,
  });
}

/** The installation lost these repositories: every link made through it to them goes. */
export async function unlinkInstallationRepositories(
  installationId: number,
  repositoryIds: readonly number[],
  db: RepositoryDb = getDb(),
): Promise<Array<{ projectId: string; repositoryId: number }>> {
  if (repositoryIds.length === 0) return [];
  const where = and(
    eq(projectRepositories.installationId, installationId),
    inArray(projectRepositories.repositoryId, [...repositoryIds]),
  ) as SQL;
  await revokeCiKeys(where, db);
  return db.delete(projectRepositories).where(where).returning({
    projectId: projectRepositories.projectId,
    repositoryId: projectRepositories.repositoryId,
  });
}

/**
 * Revokes the CI key of each link that `where` selects, before the link goes: the key is the
 * Actions secret of a repository that the project no longer links, and nothing would revoke it
 * later. A revoke without the delete only breaks that repository's CI; a delete without the
 * revoke would leave a live key that nobody tracks.
 */
async function revokeCiKeys(where: SQL, db: RepositoryDb): Promise<void> {
  const keys = db
    .select({ id: projectRepositories.ciApiKeyId })
    .from(projectRepositories)
    .where(where);
  await db
    .update(apiKeys)
    .set({ revokedAt: new Date() })
    .where(and(inArray(apiKeys.id, keys), isNull(apiKeys.revokedAt)));
}
