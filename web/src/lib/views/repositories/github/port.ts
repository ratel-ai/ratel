import { inspect } from "node:util";

/**
 * The GitHub side of linked repositories, as the Ratel GitHub App sees it. Every call runs as one
 * installation of the App, with a short-lived installation token. The Octokit adapter
 * (`octokit.ts`) talks to GitHub; the in-memory fake (`fake.ts`) stands in for it in tests.
 * `contract.test.ts` holds both to the same behavior.
 */
export interface GitHubApp {
  /** A token for one installation. Cached until 5 minutes before it expires. */
  installationToken(installationId: number): Promise<InstallationToken>;
  /**
   * The installations of this App that GitHub reports for the person who signed in
   * (`GET /user/installations`), each with the repositories of it that the person can push to.
   * `code` is the OAuth code GitHub gives the setup URL after an install, an update or an
   * authorization: it is traded once, and the person's token lives only for this call. An
   * installation can cover a whole organization while the person reaches one repository of it:
   * only those repositories count. A bad code throws.
   */
  userInstallations(code: string): Promise<UserInstallation[]>;
  /** The repositories the customer gave the installation. */
  listInstallationRepositories(installationId: number): Promise<InstallationRepository[]>;
  /** The full sha of a branch's head commit. */
  branchHead(repository: RepositoryRef, branch: string): Promise<string>;
  /**
   * The repository's tags, each with the full sha of the commit it points to (an annotated tag is
   * read through to its commit). At most {@link MAX_TAGS}, in GitHub's order (newest names first).
   * GitHub releases are tags, so this covers them.
   */
  listTags(repository: RepositoryRef): Promise<RepositoryTag[]>;
  /**
   * The full sha of the commit that `sha` (7 to 40 hex characters) names in the repository, or
   * null when the repository has no such commit.
   */
  commitOf(repository: RepositoryRef, sha: string): Promise<string | null>;
  /** Every entry of the repository at a commit, recursively. */
  readTree(repository: RepositoryRef, sha: string): Promise<RepositoryTree>;
  /** One file at a commit, as UTF-8 text. `null` when the commit has no file at that path. */
  readFile(repository: RepositoryRef, sha: string, path: string): Promise<string | null>;
  /**
   * The repository at a commit as a gzipped tarball. With `maxBytes`, the download stops past it
   * with a {@link TarballTooLargeError}: the archive never takes more memory than that.
   */
  downloadTarball(
    repository: RepositoryRef,
    sha: string,
    options?: { maxBytes?: number },
  ): Promise<Uint8Array>;
  /** The files that changed between two commits. */
  compareCommits(repository: RepositoryRef, base: string, head: string): Promise<CommitComparison>;
  /**
   * Writes the one comment of Ratel that carries `marker` on an issue or a pull request: it
   * changes the comment when one exists and adds it otherwise.
   */
  upsertIssueComment(
    repository: RepositoryRef,
    issueNumber: number,
    marker: string,
    body: string,
  ): Promise<IssueComment>;
  /** Sets one Actions secret of the repository. The value is sealed before it leaves Ratel. */
  putRepositorySecret(repository: RepositoryRef, name: string, value: string): Promise<void>;
  createPullRequest(repository: RepositoryRef, input: PullRequestInput): Promise<PullRequest>;
  /** The open pull request whose head is `branch` of the repository itself, or null. */
  findOpenPullRequest(repository: RepositoryRef, branch: string): Promise<PullRequest | null>;
  /**
   * Points `branch` at one new commit on top of `baseSha` that writes `files` (a `null` content
   * deletes that path). It creates the branch, or moves it when it exists: without `force` only
   * when `baseSha` is its head, so a commit that someone else pushed is never dropped. Only a
   * branch under {@link RATEL_BRANCH_PREFIX}: Ratel never writes to a branch of the customer, so
   * any other name is refused before a call.
   */
  writeBranch(repository: RepositoryRef, input: BranchWrite): Promise<{ sha: string }>;
}

/** The branches Ratel may write: `ratel/setup`. */
export const RATEL_BRANCH_PREFIX = "ratel/";

export type BranchWrite = {
  branch: string;
  baseSha: string;
  /** Move an existing branch even when `baseSha` is not its head. */
  force: boolean;
  message: string;
  /** Each path and its UTF-8 content; `null` deletes the path. */
  files: Record<string, string | null>;
};

/** Refuses a branch that is not Ratel's (see {@link GitHubApp.writeBranch}). */
export function assertRatelBranch(branch: string): void {
  if (!branch.startsWith(RATEL_BRANCH_PREFIX) || branch.length <= RATEL_BRANCH_PREFIX.length) {
    throw new GitHubAppError("write_branch", null);
  }
}

/** Which repository, and the installation that reads it. */
export type RepositoryRef = {
  installationId: number;
  /** `owner/name`. */
  fullName: string;
};

export type UserInstallation = {
  id: number;
  /** The login of the user or organization the App is installed on. */
  account: string;
  /** GitHub's ids of the repositories of the installation that the person can reach. */
  repositoryIds: number[];
};

/** The kind of GitHub account that owns a repository or holds an installation. */
export type AccountType = "User" | "Organization";

export type InstallationRepository = {
  /** GitHub's id: it survives a rename. */
  id: number;
  fullName: string;
  defaultBranch: string;
  private: boolean;
  /** The owner's account type, which is the installation's account. Absent when GitHub sent another. */
  ownerType?: AccountType;
};

/** The most tags {@link GitHubApp.listTags} reads: 10 pages of 100. */
export const MAX_TAGS = 1000;

/** A tag and the commit it points to. */
export type RepositoryTag = { name: string; sha: string };

export type TreeEntryType = "file" | "dir" | "symlink" | "submodule";

export type TreeEntry = {
  path: string;
  type: TreeEntryType;
  /** Bytes, for a file. */
  size?: number;
};

export type RepositoryTree = {
  sha: string;
  entries: TreeEntry[];
  /** GitHub cut the list: the repository has more entries than one call returns. */
  truncated: boolean;
};

export type ChangedFile = {
  path: string;
  status: "added" | "modified" | "removed" | "renamed" | "copied" | "changed" | "unchanged";
  /** The old path of a renamed file. */
  previousPath?: string;
  /** The unified diff of the file. GitHub leaves it out of a large or binary file. */
  patch?: string;
};

export type CommitComparison = {
  base: string;
  head: string;
  files: ChangedFile[];
};

export type IssueComment = { id: number; url: string };

export type PullRequestInput = { title: string; body: string; head: string; base: string };

export type PullRequest = { number: number; url: string };

/** The marker that finds Ratel's comment again: an HTML comment, invisible on GitHub. */
export function commentMarker(marker: string): string {
  return `<!-- ratel:${marker} -->`;
}

/**
 * An installation token. Its value is out of sight: `String`, `JSON.stringify` and `inspect` show
 * `[redacted]`, so a log line or an error that holds the token never prints it. Only
 * {@link InstallationToken.reveal} gives the value, to the one call that sends it to GitHub.
 */
export class InstallationToken {
  readonly #value: string;

  constructor(
    value: string,
    readonly expiresAt: Date,
  ) {
    this.#value = value;
  }

  reveal(): string {
    return this.#value;
  }

  /** True while more than `marginMs` is left before the token expires. */
  freshAt(now: Date, marginMs: number): boolean {
    return this.expiresAt.getTime() - now.getTime() > marginMs;
  }

  toString(): string {
    return "[redacted]";
  }

  toJSON(): string {
    return "[redacted]";
  }

  [inspect.custom](): string {
    return `InstallationToken { [redacted], expiresAt: ${this.expiresAt.toISOString()} }`;
  }
}

/**
 * A failed call to GitHub. It names the operation and GitHub's status, never the request: the
 * request holds the token, and GitHub's message can echo customer content.
 */
export class GitHubAppError extends Error {
  constructor(
    readonly operation: string,
    readonly status: number | null,
  ) {
    super(`GitHub ${operation} failed${status === null ? "" : ` (HTTP ${status})`}`);
    this.name = "GitHubAppError";
  }
}

/** A tarball past the size a reader accepts: its download stopped there. */
export class TarballTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`The tarball is past the limit of ${maxBytes} bytes`);
    this.name = "TarballTooLargeError";
  }
}

/** The repository is linked without an installation of the App, so Ratel cannot read it. */
export class RepositoryNotInstalledError extends Error {
  constructor(readonly fullName: string) {
    super(`The GitHub App is not installed on ${fullName}`);
    this.name = "RepositoryNotInstalledError";
  }
}

/** `GITHUB_APP_ID` or `GITHUB_APP_PRIVATE_KEY` is unset. */
export class GitHubAppNotConfiguredError extends Error {
  constructor() {
    super(
      "The GitHub App is not configured (create it in Settings > Repositories, or set GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY)",
    );
    this.name = "GitHubAppNotConfiguredError";
  }
}

export function splitFullName(fullName: string): { owner: string; repo: string } {
  const [owner, repo, ...rest] = fullName.split("/");
  if (!owner || !repo || rest.length > 0) throw new Error(`Not a repository name: ${fullName}`);
  return { owner, repo };
}
