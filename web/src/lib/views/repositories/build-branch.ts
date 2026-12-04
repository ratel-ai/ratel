/**
 * The words that say which branch Ratel builds from a linked repository: its default branch, kept
 * in step with GitHub (`handlers/default-branch.ts`). Pushes to it start a build (source builds,
 * simulated rebuilds, detection); a pull request from the repository builds its head. The console
 * and the MCP text say it the same way.
 */
export const BUILD_BRANCH_WORDS = {
  /** After the branch: what the branch is. */
  isDefault: "the repository's default branch.",
  /** What starts a build. */
  triggers: "Pushes to it start a build; pull requests build their head.",
} as const;

/** One repository's line for an agent: `acme/agents builds main, its default branch. …` */
export function buildBranchLine(repository: { fullName: string; defaultBranch: string }): string {
  return `${repository.fullName} builds ${repository.defaultBranch}, its default branch. ${BUILD_BRANCH_WORDS.triggers}`;
}

/** The lines of several repositories, one after the other; empty for none. */
export function buildBranchLines(
  repositories: ReadonlyArray<{ fullName: string; defaultBranch: string }>,
): string {
  return repositories.map(buildBranchLine).join(" ");
}
