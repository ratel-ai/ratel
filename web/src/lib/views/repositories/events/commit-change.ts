import type { ChangedFile, GitHubApp } from "../github/port";
import type { ProjectRepositoryRow } from "../schema";
import type { GithubEventFilter, GithubEventView } from "./store";

/**
 * What one commit of a linked repository changed, for the Project Agent: the head message and
 * branch from the stored push, and the changed files from GitHub (a compare of the push's
 * `before` and the commit, through the installation the link already uses). It needs no other
 * GitHub permission than the one that reads the repository's contents.
 */

export type CommitChangeDeps = {
  app: GitHubApp | null;
  events(projectId: string, filter: GithubEventFilter): Promise<GithubEventView[]>;
  links(projectId: string): Promise<ProjectRepositoryRow[]>;
};

export type CommitChangeFile = {
  path: string;
  status: ChangedFile["status"];
  previousPath?: string;
  /** The start of the unified diff, at most `MAX_PATCH_CHARS` characters. */
  patch?: string;
  patchTruncated?: boolean;
};

export type CommitChange = {
  repositoryId: number;
  repository: string;
  sha: string;
  /** The commit compared with: the push's `before`, else the commit's parent (`<sha>^`). */
  base: string;
  branch: string | null;
  /** The first line of the head commit's message, when a push of it was stored. */
  message: string | null;
  /** How many commits the push held. */
  commits: number | null;
  actor: string | null;
  occurredAt: string;
  /** Null when GitHub could not compare: `filesUnavailable` says why. */
  files: CommitChangeFile[] | null;
  filesTruncated: boolean;
  filesUnavailable?: string;
};

/** The longest patch returned per file. */
export const MAX_PATCH_CHARS = 2000;
/** The most files returned; a patch for the first `MAX_PATCHES` only. */
export const MAX_FILES = 100;
const MAX_PATCHES = 20;
const EVENTS_READ = 20;

/** The change of a commit, or null when no stored event names it in a repository still linked. */
export async function readCommitChange(
  projectId: string,
  input: { sha: string; repositoryId?: number },
  deps: CommitChangeDeps,
): Promise<CommitChange | null> {
  const events = await deps.events(projectId, {
    sha: input.sha,
    repositoryId: input.repositoryId,
    limit: EVENTS_READ,
  });
  const event = events.find((candidate) => candidate.type === "push") ?? events.at(-1);
  if (!event?.sha) return null;
  const link = (await deps.links(projectId)).find((row) => row.repositoryId === event.repositoryId);
  if (!link) return null;
  const before = event.type === "push" ? stringOf(event.summary.before) : null;
  const base = before ?? `${event.sha}^`;
  const change: CommitChange = {
    repositoryId: event.repositoryId,
    repository: link.fullName,
    sha: event.sha,
    base,
    branch: event.branch,
    message: event.type === "push" ? stringOf(event.summary.headMessage) : null,
    commits: typeof event.summary.commits === "number" ? event.summary.commits : null,
    actor: event.actorLogin,
    occurredAt: event.occurredAt,
    files: null,
    filesTruncated: false,
  };
  if (!deps.app || link.installationId === null) {
    return { ...change, filesUnavailable: "The GitHub App is not set up for this repository." };
  }
  try {
    const comparison = await deps.app.compareCommits(
      { installationId: link.installationId, fullName: link.fullName },
      base,
      event.sha,
    );
    return {
      ...change,
      files: comparison.files.slice(0, MAX_FILES).map(fileOf),
      filesTruncated: comparison.files.length > MAX_FILES,
    };
  } catch {
    return { ...change, filesUnavailable: "GitHub could not compare this commit with its base." };
  }
}

function fileOf(file: ChangedFile, index: number): CommitChangeFile {
  const out: CommitChangeFile = { path: file.path, status: file.status };
  if (file.previousPath) out.previousPath = file.previousPath;
  if (file.patch && index < MAX_PATCHES) {
    out.patch = file.patch.slice(0, MAX_PATCH_CHARS);
    if (file.patch.length > MAX_PATCH_CHARS) out.patchTruncated = true;
  }
  return out;
}

function stringOf(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}
