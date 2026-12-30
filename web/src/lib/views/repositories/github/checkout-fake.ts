import { execFileSync } from "node:child_process";
import { basename } from "node:path";
import { FakeGitHubApp, type FakeRepository } from "./fake";
import {
  GitHubAppError,
  type RepositoryRef,
  type RepositoryTree,
  TarballTooLargeError,
  type TreeEntry,
} from "./port";

/** A git checkout of this machine, as a repository `local/<folder>` of the fake GitHub. */
export type Checkout = { path: string; sha: string; repository: FakeRepository };

const MAX_OUTPUT = 512 * 1024 * 1024;

/** The checkout at its last commit: a change that is not committed is not there. */
export function readCheckout(path: string, id: number): Checkout {
  const sha = git(path, ["rev-parse", "HEAD"]).toString().trim();
  return {
    path,
    sha,
    repository: {
      id,
      fullName: `local/${basename(path)}`,
      defaultBranch: "main",
      private: true,
      ownerType: "Organization",
      branches: { main: sha },
      commits: { [sha]: {} },
    },
  };
}

/** The in-memory fake that reads the files of a checkout from git, binary files too. */
export class CheckoutGitHubApp extends FakeGitHubApp {
  constructor(private readonly checkouts: readonly Checkout[]) {
    super();
  }

  override async readTree(repository: RepositoryRef, sha: string): Promise<RepositoryTree> {
    const path = this.#pathOf(repository, sha, "readTree");
    if (path === null) return super.readTree(repository, sha);
    const entries = git(path, ["ls-tree", "-r", "-t", "-l", "-z", sha])
      .toString()
      .split("\0")
      .flatMap((line): TreeEntry[] => {
        const [, type, size, name] = /^\d+ (\w+) \w+ +(\S+)\t([\s\S]+)$/.exec(line) ?? [];
        if (!name) return [];
        return type === "tree"
          ? [{ path: name, type: "dir" }]
          : [{ path: name, type: "file", size: Number(size) || 0 }];
      });
    return { sha, entries, truncated: false };
  }

  override async readFile(
    repository: RepositoryRef,
    sha: string,
    file: string,
  ): Promise<string | null> {
    const path = this.#pathOf(repository, sha, "readFile");
    if (path === null) return super.readFile(repository, sha, file);
    const listed = git(path, ["ls-tree", "--name-only", sha, "--", file]).toString().trim();
    return listed === file ? git(path, ["show", `${sha}:${file}`]).toString() : null;
  }

  override async downloadTarball(
    repository: RepositoryRef,
    sha: string,
    options: { maxBytes?: number } = {},
  ): Promise<Uint8Array> {
    const path = this.#pathOf(repository, sha, "downloadTarball");
    if (path === null) return super.downloadTarball(repository, sha, options);
    const top = `${repository.fullName.replace("/", "-")}-${sha.slice(0, 7)}/`;
    const tarball = git(path, ["archive", "--format=tar.gz", `--prefix=${top}`, sha]);
    if (options.maxBytes !== undefined && tarball.byteLength > options.maxBytes) {
      throw new TarballTooLargeError(options.maxBytes);
    }
    return tarball;
  }

  #pathOf({ fullName }: RepositoryRef, sha: string, operation: string): string | null {
    const checkout = this.checkouts.find((one) => one.repository.fullName === fullName);
    if (!checkout) return null;
    if (checkout.sha !== sha) throw new GitHubAppError(operation, 404);
    return checkout.path;
  }
}

function git(path: string, args: string[]): Buffer {
  return execFileSync("git", ["-C", path, ...args], { maxBuffer: MAX_OUTPUT });
}
