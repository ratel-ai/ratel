/**
 * The words that say which branch Ratel reads from a linked repository: its default branch, kept
 * in step with GitHub (`handlers/default-branch.ts`). Ratel finds agents on it, and a push to it
 * starts a build only of the agents Ratel builds (`ratelBuilds`) whose folder it changes: a
 * simulated agent (`builder/rebuild.ts`) or a `Build on Ratel` image (`source-build/triggers.ts`).
 * An image that the customer's CI builds gets no build from Ratel. The console and the MCP text
 * say it the same way.
 */
export const BUILD_BRANCH_WORDS = {
  /** After the branch: what the branch is. */
  isDefault: "the repository's default branch.",
  /** What starts a build, for an agent Ratel builds. */
  triggers: "Pushes to it that change the folder of an agent Ratel builds start its build.",
} as const;

/** Whether Ratel builds this code agent on a push: simulated, or an image built on Ratel. */
export function ratelBuilds(agent: {
  sandboxPath: string | null;
  imageSource: string | null;
  status?: string;
}): boolean {
  if (agent.status === "missing") return false;
  return (
    agent.sandboxPath === "simulated" ||
    (agent.sandboxPath === "image" && agent.imageSource === "ratel_build")
  );
}

type Repository = { fullName: string; defaultBranch: string };

/**
 * One repository's line for an agent. `builds`: Ratel builds at least one of its agents, so the
 * line says what starts a build; otherwise it promises none.
 */
export function buildBranchLine(repository: Repository, builds: boolean): string {
  const { fullName, defaultBranch } = repository;
  return builds
    ? `${fullName} builds ${defaultBranch}, its default branch. ${BUILD_BRANCH_WORDS.triggers}`
    : `${fullName}: Ratel finds agents on ${defaultBranch}, its default branch.`;
}

/** The lines of several repositories, one after the other; empty for none. */
export function buildBranchLines(
  repositories: ReadonlyArray<Repository & { builds: boolean }>,
): string {
  return repositories.map((repository) => buildBranchLine(repository, repository.builds)).join(" ");
}
