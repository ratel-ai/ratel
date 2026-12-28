import type { ProjectRepositoryRow } from "../schema";
import { configuredGitHubApp } from "./app";
import {
  type GitHubApp,
  GitHubAppNotConfiguredError,
  RepositoryNotInstalledError,
  type TreeEntry,
} from "./port";
import { readTarballFiles, type TarballRead } from "./tarball";

/** What a link needs to be read: the repository and the App installation on it. */
export type ReadableLink = Pick<ProjectRepositoryRow, "fullName" | "installationId">;

/** A linked repository at one pinned commit. */
export type RepositorySnapshot = {
  fullName: string;
  sha: string;
  /** Every entry of the commit, sorted by path. */
  tree: TreeEntry[];
  /** GitHub cut the tree: the repository has more entries than one call returns. */
  truncated: boolean;
  /** One file of the same commit as UTF-8 text, or `null` when there is none at `path`. */
  readFile(path: string): Promise<string | null>;
  /**
   * The files of the same commit that `read` keeps, from one download of the commit's tarball:
   * for a search over every source, where one read per file costs too many requests.
   */
  readFiles?(read: TarballRead): Promise<Map<string, string>>;
};

const FULL_SHA = /^[0-9a-f]{40}$/;
/** The largest gzipped tarball a search reads: ratel-ai/ratel's is about 35 MB. */
export const MAX_TARBALL_BYTES = 150 * 1024 * 1024;

/**
 * Reads a linked repository at a commit, as the App's installation on it. The commit must be a
 * full sha: a branch moves, and a reading must name exactly what it read. With `oneDownload` every
 * `readFiles` of the snapshot searches the same tarball, which stays in memory with the snapshot.
 */
export async function readRepositoryAt(
  link: ReadableLink,
  sha: string,
  app: GitHubApp | null = configuredGitHubApp(),
  options: { oneDownload?: boolean } = {},
): Promise<RepositorySnapshot> {
  if (!FULL_SHA.test(sha)) throw new Error(`Not a full commit sha: ${sha}`);
  if (!app) throw new GitHubAppNotConfiguredError();
  if (link.installationId === null) throw new RepositoryNotInstalledError(link.fullName);
  const repository = { installationId: link.installationId, fullName: link.fullName };
  const tree = await app.readTree(repository, sha);
  const download = () => app.downloadTarball(repository, sha, { maxBytes: MAX_TARBALL_BYTES });
  let kept: Promise<Uint8Array> | undefined;
  const tarball = () => {
    if (!options.oneDownload) return download();
    kept ??= download();
    return kept;
  };
  return {
    fullName: link.fullName,
    sha,
    tree: [...tree.entries].sort((a, b) => a.path.localeCompare(b.path)),
    truncated: tree.truncated,
    readFile: (path) => app.readFile(repository, sha, path),
    readFiles: async (read) => readTarballFiles(await tarball(), read),
  };
}
