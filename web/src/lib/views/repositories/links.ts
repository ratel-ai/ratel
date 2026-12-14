import type { AccountType, GitHubApp, InstallationRepository } from "./github/port";
import type { OrganizationGithubInstallationRow, ProjectRepositoryRow } from "./schema";
import type { LinkInput } from "./store";

/**
 * The repositories of a project as the console and MCP show and change them. A project links a
 * repository only from an installation its organization connected (`setup.ts`, `connection.ts`),
 * and the name and the default branch come from GitHub, never from the caller.
 */
export type LinkDeps = {
  app: GitHubApp | null;
  /** The installations the project's organization connected. */
  installations(projectId: string): Promise<OrganizationGithubInstallationRow[]>;
  links(projectId: string): Promise<ProjectRepositoryRow[]>;
  /** Writes the link; false when the organization's grant no longer holds the repository. */
  link(input: LinkInput): Promise<boolean>;
  unlink(projectId: string, repositoryId: number): Promise<boolean>;
  /** Queues the detection of the repository's code agents. A failure never fails the link. */
  detect?(projectId: string, repositoryId: number): Promise<void>;
};

export type LinkedRepository = {
  repositoryId: number;
  fullName: string;
  installationId: number | null;
  defaultBranch: string;
  linkedAt: string;
};

export type AvailableRepository = {
  repositoryId: number;
  fullName: string;
  installationId: number;
  defaultBranch: string;
  private: boolean;
};

export type ProjectRepositories = {
  /** The GitHub App is set up on this deployment. */
  configured: boolean;
  installations: Array<{
    installationId: number;
    account: string;
    /** Whose installation it is, as its repositories' owner says; null when GitHub did not answer. */
    accountType: AccountType | null;
    reachable: boolean;
  }>;
  linked: LinkedRepository[];
  /**
   * The repositories of the organization's installations that the project has not linked. Each
   * project of the organization sees the same ones.
   */
  available: AvailableRepository[];
};

export type LinkResult =
  | { ok: true; repository: LinkedRepository; created: boolean }
  | { ok: false; reason: "not_configured" | "not_available" };

export async function listProjectRepositories(
  projectId: string,
  deps: LinkDeps,
): Promise<ProjectRepositories> {
  const [grants, rows] = await Promise.all([deps.installations(projectId), deps.links(projectId)]);
  const linked = rows.map(toLinked);
  const linkedIds = new Set(linked.map((link) => link.repositoryId));
  const reachable = await reachableRepositories(grants, deps.app);
  return {
    configured: deps.app !== null,
    installations: grants.map((grant) => ({
      installationId: grant.installationId,
      account: grant.account,
      accountType: reachable.get(grant.installationId)?.accountType ?? null,
      reachable: reachable.has(grant.installationId),
    })),
    linked,
    available: [...reachable.values()]
      .flatMap((installation) => installation.repositories)
      .filter((repository) => !linkedIds.has(repository.repositoryId))
      .sort((a, b) => a.fullName.localeCompare(b.fullName)),
  };
}

/** Links a repository of a granted installation, with its name and default branch from GitHub. */
export async function linkProjectRepository(
  input: { projectId: string; repositoryId: number; linkedBy: string },
  deps: LinkDeps,
): Promise<LinkResult> {
  if (!deps.app) return { ok: false, reason: "not_configured" };
  const [grants, rows] = await Promise.all([
    deps.installations(input.projectId),
    deps.links(input.projectId),
  ]);
  const reachable = await reachableRepositories(grants, deps.app);
  const repository = [...reachable.values()]
    .flatMap((installation) => installation.repositories)
    .find((candidate) => candidate.repositoryId === input.repositoryId);
  if (!repository) return { ok: false, reason: "not_available" };
  const existing = rows.find((row) => row.repositoryId === input.repositoryId);
  const linked = await deps.link({
    projectId: input.projectId,
    repositoryId: repository.repositoryId,
    fullName: repository.fullName,
    installationId: repository.installationId,
    defaultBranch: repository.defaultBranch,
    linkedBy: input.linkedBy,
    // A link made again keeps its settings.
    ...(existing
      ? {
          versionBranches: existing.versionBranches,
          pullRequests: existing.pullRequests,
          configPath: existing.configPath,
        }
      : {}),
  });
  // A disconnect that committed while GitHub answered took the grant away.
  if (!linked) return { ok: false, reason: "not_available" };
  await deps.detect?.(input.projectId, repository.repositoryId).catch(() => undefined);
  return {
    ok: true,
    created: !existing,
    repository: {
      repositoryId: repository.repositoryId,
      fullName: repository.fullName,
      installationId: repository.installationId,
      defaultBranch: repository.defaultBranch,
      linkedAt: (existing?.linkedAt ?? new Date()).toISOString(),
    },
  };
}

/** Unlinks a repository. False when the project did not link it. */
export function unlinkProjectRepository(
  input: { projectId: string; repositoryId: number },
  deps: LinkDeps,
): Promise<boolean> {
  return deps.unlink(input.projectId, input.repositoryId);
}

/**
 * The repositories of each granted installation that GitHub answers for and that the grant holds
 * (the ones the person who granted it reaches). An installation GitHub refuses (removed,
 * suspended) is left out: the webhook removes it soon. Each installation also carries its
 * account's type, read from the owner of any of its repositories (they all share the owner).
 */
async function reachableRepositories(
  grants: readonly OrganizationGithubInstallationRow[],
  app: GitHubApp | null,
): Promise<Map<number, ReachableInstallation>> {
  const reachable = new Map<number, ReachableInstallation>();
  if (!app) return reachable;
  await Promise.all(
    grants.map(async (grant) => {
      const repositories = await app
        .listInstallationRepositories(grant.installationId)
        .catch(() => null);
      if (!repositories) return;
      const granted = new Set(grant.repositoryIds);
      reachable.set(grant.installationId, {
        accountType: repositories.find((repository) => repository.ownerType)?.ownerType ?? null,
        repositories: repositories
          .filter((repository) => granted.has(repository.id))
          .map((repository) => toAvailable(grant.installationId, repository)),
      });
    }),
  );
  return reachable;
}

type ReachableInstallation = {
  accountType: AccountType | null;
  repositories: AvailableRepository[];
};

function toAvailable(
  installationId: number,
  repository: InstallationRepository,
): AvailableRepository {
  return {
    repositoryId: repository.id,
    fullName: repository.fullName,
    installationId,
    defaultBranch: repository.defaultBranch,
    private: repository.private,
  };
}

function toLinked(row: ProjectRepositoryRow): LinkedRepository {
  return {
    repositoryId: row.repositoryId,
    fullName: row.fullName,
    installationId: row.installationId,
    defaultBranch: row.defaultBranch,
    linkedAt: row.linkedAt.toISOString(),
  };
}
