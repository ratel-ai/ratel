import { randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import sodium from "libsodium-wrappers";
import {
  assertRatelBranch,
  type BranchWrite,
  type ChangedFile,
  type CommitComparison,
  commentMarker,
  type GitHubApp,
  GitHubAppError,
  type InstallationRepository,
  InstallationToken,
  type IssueComment,
  MAX_TAGS,
  type PullRequest,
  type PullRequestInput,
  type RepositoryRef,
  type RepositoryTag,
  type RepositoryTree,
  TarballTooLargeError,
  type TreeEntry,
  type UserInstallation,
} from "./port";
import { sealSecret } from "./seal";

/** A repository of the fake: its files at each commit. */
export type FakeRepository = InstallationRepository & {
  /** Each commit sha and its files (path to UTF-8 content). */
  commits: Record<string, Record<string, string>>;
  /** Each branch and its head commit sha. */
  branches?: Record<string, string>;
  /** Each tag and the commit sha it points to, in the order `listTags` gives them. */
  tags?: Record<string, string>;
};

export type FakeComment = { id: number; issueNumber: number; body: string };

/**
 * An in-memory {@link GitHubApp} for domain tests. Seed it with installations and repositories;
 * it records the comments, secrets and pull requests that callers write.
 */
export class FakeGitHubApp implements GitHubApp {
  readonly comments = new Map<string, FakeComment[]>();
  /**
   * The secrets as GitHub holds them: sealed with the repository's public key, as the request
   * body carries them. {@link FakeGitHubApp.openSecret} opens one, as GitHub Actions would.
   */
  readonly secrets = new Map<string, Map<string, string>>();
  /** Each branch write, in order. */
  readonly branchWrites: Array<{ fullName: string } & BranchWrite & { sha: string }> = [];
  readonly pullRequests = new Map<string, Array<PullRequestInput & PullRequest>>();
  /** How many tokens the fake minted, per installation. */
  readonly mintedTokens = new Map<number, number>();
  /** The installations each OAuth code reports, as `userInstallations` reads them. */
  readonly userCodes = new Map<string, UserInstallation[]>();
  readonly #installations = new Map<number, FakeRepository[]>();
  #keyPair: { publicKey: Uint8Array; privateKey: Uint8Array } | null = null;
  #nextId = 1;

  constructor(private readonly now: () => Date = () => new Date()) {}

  /** Gives an installation a repository. */
  addRepository(installationId: number, repository: FakeRepository): this {
    const list = this.#installations.get(installationId) ?? [];
    this.#installations.set(installationId, [...list, repository]);
    return this;
  }

  async installationToken(installationId: number): Promise<InstallationToken> {
    if (!this.#installations.has(installationId)) {
      throw new GitHubAppError("installationToken", 404);
    }
    const count = (this.mintedTokens.get(installationId) ?? 0) + 1;
    this.mintedTokens.set(installationId, count);
    const expiresAt = new Date(this.now().getTime() + 60 * 60_000);
    return new InstallationToken(`ghs_fake_${installationId}_${count}`, expiresAt);
  }

  async userInstallations(code: string): Promise<UserInstallation[]> {
    const installations = this.userCodes.get(code);
    if (!installations) throw new GitHubAppError("userInstallations", 401);
    return installations.map((installation) => ({
      ...installation,
      repositoryIds: [...installation.repositoryIds],
    }));
  }

  async listInstallationRepositories(installationId: number): Promise<InstallationRepository[]> {
    const list = this.#installations.get(installationId);
    if (!list) throw new GitHubAppError("listInstallationRepositories", 404);
    return list.map(({ id, fullName, defaultBranch, private: isPrivate, ownerType }) => ({
      id,
      fullName,
      defaultBranch,
      private: isPrivate,
      ...(ownerType ? { ownerType } : {}),
    }));
  }

  async branchHead(repository: RepositoryRef, branch: string): Promise<string> {
    const sha = this.#repository(repository, "branchHead").branches?.[branch];
    if (!sha) throw new GitHubAppError("branchHead", 404);
    return sha;
  }

  async listTags(repository: RepositoryRef): Promise<RepositoryTag[]> {
    const tags = this.#repository(repository, "listTags").tags ?? {};
    return Object.entries(tags)
      .slice(0, MAX_TAGS)
      .map(([name, sha]) => ({ name, sha }));
  }

  async commitOf(repository: RepositoryRef, sha: string): Promise<string | null> {
    const commits = Object.keys(this.#repository(repository, "commitOf").commits);
    const found = commits.filter((commit) => commit.startsWith(sha.toLowerCase()));
    return found.length === 1 ? found[0] : null;
  }

  async readTree(repository: RepositoryRef, sha: string): Promise<RepositoryTree> {
    const files = this.#commit(repository, sha, "readTree");
    return { sha, entries: treeOf(files), truncated: false };
  }

  async readFile(repository: RepositoryRef, sha: string, path: string): Promise<string | null> {
    return this.#commit(repository, sha, "readFile")[path] ?? null;
  }

  async downloadTarball(
    repository: RepositoryRef,
    sha: string,
    options: { maxBytes?: number } = {},
  ): Promise<Uint8Array> {
    const files = this.#commit(repository, sha, "downloadTarball");
    // As GitHub's: the files under one folder `<owner>-<repo>-<short sha>/`.
    const top = `${repository.fullName.replace("/", "-")}-${sha.slice(0, 7)}`;
    const tarball = gzipSync(tarOf(top, files));
    if (options.maxBytes !== undefined && tarball.byteLength > options.maxBytes) {
      throw new TarballTooLargeError(options.maxBytes);
    }
    return tarball;
  }

  async compareCommits(
    repository: RepositoryRef,
    base: string,
    head: string,
  ): Promise<CommitComparison> {
    const before = this.#commit(repository, base, "compareCommits");
    const after = this.#commit(repository, head, "compareCommits");
    const files: ChangedFile[] = [];
    for (const path of new Set([...Object.keys(before), ...Object.keys(after)])) {
      // As GitHub's: each changed file with its unified patch.
      if (!(path in before)) files.push({ path, status: "added", patch: patchOf("", after[path]) });
      else if (!(path in after))
        files.push({ path, status: "removed", patch: patchOf(before[path], "") });
      else if (before[path] !== after[path])
        files.push({ path, status: "modified", patch: patchOf(before[path], after[path]) });
    }
    return { base, head, files: files.sort((a, b) => a.path.localeCompare(b.path)) };
  }

  async upsertIssueComment(
    repository: RepositoryRef,
    issueNumber: number,
    marker: string,
    body: string,
  ): Promise<IssueComment> {
    this.#repository(repository, "upsertIssueComment");
    const list = this.comments.get(repository.fullName) ?? [];
    const tagged = `${commentMarker(marker)}\n${body}`;
    const existing = list.find(
      (comment) =>
        comment.issueNumber === issueNumber && comment.body.includes(commentMarker(marker)),
    );
    if (existing) existing.body = tagged;
    const comment = existing ?? { id: this.#nextId++, issueNumber, body: tagged };
    if (!existing) this.comments.set(repository.fullName, [...list, comment]);
    return { id: comment.id, url: commentUrl(repository, issueNumber, comment.id) };
  }

  async putRepositorySecret(repository: RepositoryRef, name: string, value: string): Promise<void> {
    this.#repository(repository, "putRepositorySecret");
    const publicKey = sodium.to_base64(
      (await this.#keys()).publicKey,
      sodium.base64_variants.ORIGINAL,
    );
    const secrets = this.secrets.get(repository.fullName) ?? new Map<string, string>();
    secrets.set(name, await sealSecret(value, publicKey));
    this.secrets.set(repository.fullName, secrets);
  }

  /** The plain value of a secret, opened with the fake's private key; null when it is not set. */
  async openSecret(fullName: string, name: string): Promise<string | null> {
    const sealed = this.secrets.get(fullName)?.get(name);
    if (sealed === undefined) return null;
    const { publicKey, privateKey } = await this.#keys();
    const opened = sodium.crypto_box_seal_open(
      sodium.from_base64(sealed, sodium.base64_variants.ORIGINAL),
      publicKey,
      privateKey,
    );
    return sodium.to_string(opened);
  }

  async findOpenPullRequest(
    repository: RepositoryRef,
    branch: string,
  ): Promise<PullRequest | null> {
    this.#repository(repository, "findOpenPullRequest");
    const found = (this.pullRequests.get(repository.fullName) ?? []).find(
      (pr) => pr.head === branch,
    );
    return found ? { number: found.number, url: found.url } : null;
  }

  async writeBranch(repository: RepositoryRef, input: BranchWrite): Promise<{ sha: string }> {
    assertRatelBranch(input.branch);
    const found = this.#repository(repository, "writeBranch");
    const base = this.#commit(repository, input.baseSha, "writeBranch");
    const head = found.branches?.[input.branch];
    // GitHub refuses an update that is not a fast-forward, unless it is forced.
    if (head && head !== input.baseSha && !input.force)
      throw new GitHubAppError("writeBranch", 422);
    const sha = randomBytes(20).toString("hex");
    const files = { ...base };
    for (const [path, content] of Object.entries(input.files)) {
      if (content === null) delete files[path];
      else files[path] = content;
    }
    found.commits[sha] = files;
    found.branches = { ...found.branches, [input.branch]: sha };
    this.branchWrites.push({ fullName: repository.fullName, ...input, sha });
    return { sha };
  }

  async #keys(): Promise<{ publicKey: Uint8Array; privateKey: Uint8Array }> {
    await sodium.ready;
    this.#keyPair ??= sodium.crypto_box_keypair();
    return this.#keyPair;
  }

  async createPullRequest(
    repository: RepositoryRef,
    input: PullRequestInput,
  ): Promise<PullRequest> {
    this.#repository(repository, "createPullRequest");
    const list = this.pullRequests.get(repository.fullName) ?? [];
    const number = list.length + 1;
    const pullRequest = {
      ...input,
      number,
      url: `https://github.com/${repository.fullName}/pull/${number}`,
    };
    this.pullRequests.set(repository.fullName, [...list, pullRequest]);
    return { number, url: pullRequest.url };
  }

  #repository(repository: RepositoryRef, operation: string): FakeRepository {
    const found = this.#installations
      .get(repository.installationId)
      ?.find((candidate) => candidate.fullName === repository.fullName);
    if (!found) throw new GitHubAppError(operation, 404);
    return found;
  }

  #commit(repository: RepositoryRef, sha: string, operation: string): Record<string, string> {
    const files = this.#repository(repository, operation).commits[sha];
    if (!files) throw new GitHubAppError(operation, 404);
    return files;
  }
}

/** The files of a commit as tree entries: each file and each folder above it, sorted by path. */
function treeOf(files: Record<string, string>): TreeEntry[] {
  const entries = new Map<string, TreeEntry>();
  for (const [path, content] of Object.entries(files)) {
    const parts = path.split("/");
    for (let depth = 1; depth < parts.length; depth++) {
      const dir = parts.slice(0, depth).join("/");
      entries.set(dir, { path: dir, type: "dir" });
    }
    entries.set(path, { path, type: "file", size: Buffer.byteLength(content) });
  }
  return [...entries.values()].sort((a, b) => a.path.localeCompare(b.path));
}

/** A ustar archive of the files under the folder `top`. */
function tarOf(top: string, files: Record<string, string>): Buffer {
  const blocks: Buffer[] = [];
  for (const [path, content] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) {
    const body = Buffer.from(content);
    blocks.push(tarHeader(`${top}/${path}`, body.length));
    blocks.push(Buffer.concat([body, Buffer.alloc((512 - (body.length % 512)) % 512)]));
  }
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}

function tarHeader(path: string, size: number): Buffer {
  const header = Buffer.alloc(512);
  // A path over 100 bytes goes in the 155-byte prefix, cut at a slash.
  const cut = Buffer.byteLength(path) > 100 ? path.lastIndexOf("/", 155) : -1;
  header.write(cut > 0 ? path.slice(cut + 1) : path, 0, 100);
  header.write("0000644\0", 100);
  header.write("0000000\0", 108);
  header.write("0000000\0", 116);
  header.write(`${size.toString(8).padStart(11, "0")}\0`, 124);
  header.write("00000000000\0", 136);
  header.write("        ", 148);
  header.write("0", 156);
  header.write("ustar\u000000", 257);
  if (cut > 0) header.write(path.slice(0, cut), 345, 155);
  const sum = header.reduce((total, byte) => total + byte, 0);
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  return header;
}

/**
 * The unified patch of a file, as GitHub's comparison gives it: one hunk from 3 lines before the
 * first change to 3 lines after the last, from a line diff (longest common subsequence).
 */
function patchOf(before: string, after: string): string {
  const a = linesOf(before);
  const b = linesOf(after);
  // common[i][j]: the longest common subsequence of a[i..] and b[j..].
  const common = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  );
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      common[i][j] =
        a[i] === b[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
    }
  }
  const ops: Array<{ kind: " " | "-" | "+"; line: string }> = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      ops.push({ kind: " ", line: a[i++] });
      j++;
    } else if (i < a.length && (j === b.length || common[i + 1][j] >= common[i][j + 1])) {
      // A removed line before an added one, as git writes them.
      ops.push({ kind: "-", line: a[i++] });
    } else {
      ops.push({ kind: "+", line: b[j++] });
    }
  }
  const changed = ops.flatMap((op, index) => (op.kind === " " ? [] : [index]));
  const from = Math.max(0, (changed[0] ?? 0) - 3);
  const to = Math.min(ops.length, (changed.at(-1) ?? 0) + 4);
  const before_ = ops.slice(0, from).filter((op) => op.kind !== "+").length;
  const after_ = ops.slice(0, from).filter((op) => op.kind !== "-").length;
  const hunk = ops.slice(from, to);
  const oldCount = hunk.filter((op) => op.kind !== "+").length;
  const newCount = hunk.filter((op) => op.kind !== "-").length;
  const start = (offset: number, count: number) => (count === 0 ? offset : offset + 1);
  return [
    `@@ -${start(before_, oldCount)},${oldCount} +${start(after_, newCount)},${newCount} @@`,
    ...hunk.map((op) => `${op.kind}${op.line}`),
  ].join("\n");
}

function linesOf(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

function commentUrl(repository: RepositoryRef, issueNumber: number, id: number): string {
  return `https://github.com/${repository.fullName}/issues/${issueNumber}#issuecomment-${id}`;
}
