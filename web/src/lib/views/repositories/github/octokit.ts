import { setTimeout as delay } from "node:timers/promises";
import { createAppAuth } from "@octokit/auth-app";
import { Octokit } from "@octokit/rest";
import { withFeatureSpan } from "@/lib/contracts/feature-spans";
import {
  type AccountType,
  assertRatelBranch,
  type ChangedFile,
  commentMarker,
  type GitHubApp,
  GitHubAppError,
  InstallationToken,
  MAX_TAGS,
  type RepositoryRef,
  splitFullName,
  TarballTooLargeError,
  type TreeEntry,
  type TreeEntryType,
} from "./port";
import { sealSecret } from "./seal";

export type OctokitGitHubAppOptions = {
  appId: string;
  /** PEM. Escaped `\n` are read as new lines. */
  privateKey: string;
  /** The App's OAuth client, for `userInstallations`. Without it that call refuses. */
  clientId?: string;
  clientSecret?: string;
  /** GitHub Enterprise: `https://<host>/api/v3`. */
  baseUrl?: string;
  /** For tests: the fetch every request goes through. */
  fetch?: typeof fetch;
  now?: () => Date;
  /** For tests: the wait before a read is sent again. */
  sleep?: (ms: number) => Promise<unknown>;
};

/** A cached token is used until this long before it expires. */
export const TOKEN_REFRESH_MARGIN_MS = 5 * 60_000;

/** The wait before each new attempt of a read that GitHub failed: one entry per extra attempt. */
const READ_RETRY_WAITS_MS = [500, 2_000];

/** Octokit's own logging is off: its debug lines can carry request details. */
const SILENT = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };

/** `@octokit/auth-app` caches tokens too. This adapter keeps its own cache, so that one is off. */
const NO_CACHE = {
  get: async (_key: string) => undefined as unknown as string,
  set: async (_key: string, _value: string) => {},
};

/**
 * The {@link GitHubApp} that talks to GitHub as the Ratel GitHub App. It signs a JWT with the
 * private key, trades it for an installation token, and keeps each token in memory until 5
 * minutes before it expires. Each call to GitHub runs in the feature span
 * `feature.repositories.github.<operation>`. A read of a repository is sent again after a short
 * GitHub fault, a write never is: a repeat could write twice. A failure becomes a
 * {@link GitHubAppError}, which holds no request, so no token and no key reach a log.
 */
export function createOctokitGitHubApp(options: OctokitGitHubAppOptions): GitHubApp {
  const now = options.now ?? (() => new Date());
  const sleep = options.sleep ?? delay;
  const clientOptions = {
    baseUrl: options.baseUrl,
    request: options.fetch ? { fetch: options.fetch } : undefined,
    log: SILENT,
  };
  const appAuth = createAppAuth({
    appId: options.appId,
    privateKey: options.privateKey,
    ...(options.clientId && options.clientSecret
      ? { clientId: options.clientId, clientSecret: options.clientSecret }
      : {}),
    request: new Octokit(clientOptions).request,
    cache: NO_CACHE,
    log: SILENT,
  });
  const tokens = new Map<number, InstallationToken>();

  async function installationToken(installationId: number): Promise<InstallationToken> {
    const cached = tokens.get(installationId);
    if (cached?.freshAt(now(), TOKEN_REFRESH_MARGIN_MS)) return cached;
    const token = await call("installation_token", installationId, async () => {
      const auth = await appAuth({ type: "installation", installationId });
      return new InstallationToken(auth.token, new Date(auth.expiresAt));
    });
    tokens.set(installationId, token);
    return token;
  }

  async function client(installationId: number): Promise<Octokit> {
    const token = await installationToken(installationId);
    return new Octokit({ ...clientOptions, auth: token.reveal() });
  }

  /** Runs one GitHub call as `repository`'s installation, in its span. */
  function onRepository<T>(
    operation: string,
    repository: RepositoryRef,
    work: (octokit: Octokit, owner: string, repo: string) => Promise<T>,
  ): Promise<T> {
    const { owner, repo } = splitFullName(repository.fullName);
    return call(operation, repository.installationId, async () =>
      work(await client(repository.installationId), owner, repo),
    );
  }

  /** Runs `read`, and again after a wait when GitHub fails. Never give it a write. */
  async function retried<T>(read: () => Promise<T>): Promise<T> {
    for (const wait of READ_RETRY_WAITS_MS) {
      try {
        return await read();
      } catch (error) {
        if (!isGitHubFault(error)) throw error;
        await sleep(wait);
      }
    }
    return read();
  }

  /** {@link onRepository} for work that only reads, so all of it can run again. */
  function readRepository<T>(
    operation: string,
    repository: RepositoryRef,
    work: (octokit: Octokit, owner: string, repo: string) => Promise<T>,
  ): Promise<T> {
    return onRepository(operation, repository, (octokit, owner, repo) =>
      retried(() => work(octokit, owner, repo)),
    );
  }

  return {
    installationToken,

    userInstallations: (code) =>
      call("user_installations", null, async () => {
        if (!options.clientId || !options.clientSecret) {
          throw new GitHubAppError("user_installations", null);
        }
        // The person's token lives only for this call: it is never stored.
        const user = await appAuth({ type: "oauth-user", code });
        const octokit = new Octokit({ ...clientOptions, auth: user.token });
        const installations = await octokit.paginate(
          octokit.rest.apps.listInstallationsForAuthenticatedUser,
          { per_page: 100 },
        );
        // One installation GitHub refuses (suspended, SAML SSO, a limit) never hides the others.
        const settled = await Promise.allSettled(
          installations.map(async (installation) => {
            const repositories = await octokit.paginate(
              octokit.rest.apps.listInstallationReposForAuthenticatedUser,
              { installation_id: installation.id, per_page: 100 },
            );
            // GitHub also lists the repositories the person can only read: the App writes to a
            // repository of the grant (its secret, the setup branch), so only push or admin counts.
            const writable = repositories.filter(
              (repository) => repository.permissions?.push || repository.permissions?.admin,
            );
            return {
              id: installation.id,
              account: accountLogin(installation.account),
              repositoryIds: writable.map((repository) => repository.id),
            };
          }),
        );
        const listed = settled.flatMap((result) =>
          result.status === "fulfilled" ? [result.value] : [],
        );
        // Every one refused (a limit, a bad token): an error, never an empty list that looks true.
        const refused = settled.find((result) => result.status === "rejected");
        if (listed.length === 0 && refused) throw refused.reason;
        return listed;
      }),

    listInstallationRepositories: (installationId) =>
      call("list_installation_repositories", installationId, async () => {
        const octokit = await client(installationId);
        const repositories = await octokit.paginate(
          octokit.rest.apps.listReposAccessibleToInstallation,
          { per_page: 100 },
        );
        return repositories.map((repository) => ({
          id: repository.id,
          fullName: repository.full_name,
          defaultBranch: repository.default_branch,
          private: repository.private,
          ...ownerType(repository.owner),
        }));
      }),

    branchHead: (repository, branch) =>
      readRepository("branch_head", repository, async (octokit, owner, repo) => {
        const { data } = await octokit.rest.repos.getBranch({ owner, repo, branch });
        return data.commit.sha;
      }),

    listTags: (repository) =>
      readRepository("list_tags", repository, async (octokit, owner, repo) => {
        let read = 0;
        const tags = await octokit.paginate(
          octokit.rest.repos.listTags,
          { owner, repo, per_page: 100 },
          (response, done) => {
            read += response.data.length;
            if (read >= MAX_TAGS) done();
            return response.data.map((tag) => ({ name: tag.name, sha: tag.commit.sha }));
          },
        );
        return tags.slice(0, MAX_TAGS);
      }),

    commitOf: (repository, sha) =>
      readRepository("commit_of", repository, async (octokit, owner, repo) => {
        try {
          const { data } = await octokit.rest.repos.getCommit({
            owner,
            repo,
            ref: sha,
            per_page: 1,
          });
          return data.sha;
        } catch (error) {
          // 404: no such commit; 422: the short sha names more than one, or is not a commit.
          const status = statusOf(error);
          if (status === 404 || status === 422) return null;
          throw error;
        }
      }),

    readTree: (repository, sha) =>
      readRepository("read_tree", repository, async (octokit, owner, repo) => {
        const { data } = await octokit.rest.git.getTree({
          owner,
          repo,
          tree_sha: sha,
          recursive: "true",
        });
        const entries: TreeEntry[] = data.tree.flatMap((entry) =>
          entry.path ? [toTreeEntry(entry.path, entry.type, entry.mode, entry.size)] : [],
        );
        return { sha, entries, truncated: data.truncated };
      }),

    readFile: (repository, sha, path) =>
      readRepository("read_file", repository, async (octokit, owner, repo) => {
        try {
          const { data } = await octokit.rest.repos.getContent({
            owner,
            repo,
            path,
            ref: sha,
            mediaType: { format: "raw" },
          });
          // Octokit reads a raw body as text or as bytes by its content type. A folder answers
          // with its listing, an object: it is not a file.
          const raw: unknown = data;
          if (typeof raw === "string") return raw;
          if (raw instanceof ArrayBuffer) return new TextDecoder().decode(raw);
          return null;
        } catch (error) {
          if (statusOf(error) === 404) return null;
          throw error;
        }
      }),

    downloadTarball: (repository, sha, options = {}) =>
      onRepository("download_tarball", repository, async (octokit, owner, repo) => {
        const { maxBytes } = options;
        if (maxBytes === undefined) {
          const { data } = await retried(() =>
            octokit.rest.repos.downloadTarballArchive({ owner, repo, ref: sha }),
          );
          return new Uint8Array(data as ArrayBuffer);
        }
        // The body as a stream, stopped past the limit: a large archive never fills the memory.
        // Only the request is retried, not a stream that breaks.
        const { data } = await retried(() =>
          octokit.rest.repos.downloadTarballArchive({
            owner,
            repo,
            ref: sha,
            request: { parseSuccessResponseBody: false },
          }),
        );
        return readCapped(data as unknown as ReadableStream<Uint8Array>, maxBytes);
      }),

    compareCommits: (repository, base, head) =>
      readRepository("compare_commits", repository, async (octokit, owner, repo) => {
        const { data } = await octokit.rest.repos.compareCommitsWithBasehead({
          owner,
          repo,
          basehead: `${base}...${head}`,
        });
        const files: ChangedFile[] = (data.files ?? []).map((file) => ({
          path: file.filename,
          status: file.status,
          ...(file.previous_filename ? { previousPath: file.previous_filename } : {}),
          ...(file.patch ? { patch: file.patch } : {}),
        }));
        return { base, head, files };
      }),

    upsertIssueComment: (repository, issueNumber, marker, body) =>
      onRepository("upsert_issue_comment", repository, async (octokit, owner, repo) => {
        const tag = commentMarker(marker);
        const tagged = `${tag}\n${body}`;
        const comments = await octokit.paginate(octokit.rest.issues.listComments, {
          owner,
          repo,
          issue_number: issueNumber,
          per_page: 100,
        });
        // Only a comment the App wrote: anyone can paste the marker into their own.
        const existing = comments.find(
          (comment) =>
            comment.performed_via_github_app?.id === Number(options.appId) &&
            comment.body?.includes(tag),
        );
        const { data } = existing
          ? await octokit.rest.issues.updateComment({
              owner,
              repo,
              comment_id: existing.id,
              body: tagged,
            })
          : await octokit.rest.issues.createComment({
              owner,
              repo,
              issue_number: issueNumber,
              body: tagged,
            });
        return { id: data.id, url: data.html_url };
      }),

    putRepositorySecret: (repository, name, value) =>
      onRepository("put_repository_secret", repository, async (octokit, owner, repo) => {
        const { data: key } = await octokit.rest.actions.getRepoPublicKey({ owner, repo });
        await octokit.rest.actions.createOrUpdateRepoSecret({
          owner,
          repo,
          secret_name: name,
          encrypted_value: await sealSecret(value, key.key),
          key_id: key.key_id,
        });
      }),

    createPullRequest: (repository, input) =>
      onRepository("create_pull_request", repository, async (octokit, owner, repo) => {
        const { data } = await octokit.rest.pulls.create({ owner, repo, ...input });
        return { number: data.number, url: data.html_url };
      }),

    findOpenPullRequest: (repository, branch) =>
      readRepository("find_open_pull_request", repository, async (octokit, owner, repo) => {
        const { data } = await octokit.rest.pulls.list({
          owner,
          repo,
          state: "open",
          head: `${owner}:${branch}`,
          per_page: 1,
        });
        const [found] = data;
        return found ? { number: found.number, url: found.html_url } : null;
      }),

    writeBranch: async (repository, input) => {
      assertRatelBranch(input.branch);
      return onRepository("write_branch", repository, async (octokit, owner, repo) => {
        const { data: base } = await octokit.rest.git.getCommit({
          owner,
          repo,
          commit_sha: input.baseSha,
        });
        const { data: tree } = await octokit.rest.git.createTree({
          owner,
          repo,
          base_tree: base.tree.sha,
          tree: Object.entries(input.files).map(([path, content]) =>
            content === null
              ? { path, mode: "100644" as const, type: "blob" as const, sha: null }
              : { path, mode: "100644" as const, type: "blob" as const, content },
          ),
        });
        const { data: commit } = await octokit.rest.git.createCommit({
          owner,
          repo,
          message: input.message,
          tree: tree.sha,
          parents: [input.baseSha],
        });
        try {
          await octokit.rest.git.updateRef({
            owner,
            repo,
            ref: `heads/${input.branch}`,
            sha: commit.sha,
            force: input.force,
          });
        } catch (error) {
          // No such branch yet: GitHub answers 422 to an update of a missing ref, and also to an
          // update that is not a fast-forward. Only a missing ref is created.
          if (![404, 422].includes(statusOf(error) ?? 0)) throw error;
          const exists = await octokit.rest.git
            .getRef({ owner, repo, ref: `heads/${input.branch}` })
            .then(
              () => true,
              (lookup: unknown) => {
                if (statusOf(lookup) === 404) return false;
                throw lookup;
              },
            );
          if (exists) throw error;
          await octokit.rest.git.createRef({
            owner,
            repo,
            ref: `refs/heads/${input.branch}`,
            sha: commit.sha,
          });
        }
        return { sha: commit.sha };
      });
    },
  };
}

/**
 * Runs `work` in the span `feature.repositories.github.<operation>`. Any failure is replaced by a
 * {@link GitHubAppError} with GitHub's status only: Octokit's errors hold the request.
 */
async function call<T>(
  operation: string,
  /** Null for a call that runs as a person, not as one installation. */
  installationId: number | null,
  work: () => Promise<T>,
): Promise<T> {
  return withFeatureSpan(
    "repositories",
    `github.${operation}`,
    async () => {
      try {
        return await work();
      } catch (error) {
        throw error instanceof GitHubAppError || error instanceof TarballTooLargeError
          ? error
          : new GitHubAppError(operation, statusOf(error));
      }
    },
    installationId === null ? {} : { attributes: { "github.installation_id": installationId } },
  );
}

function toTreeEntry(
  path: string,
  type: string | undefined,
  mode: string | undefined,
  size: number | undefined,
): TreeEntry {
  const kind: TreeEntryType =
    type === "tree"
      ? "dir"
      : type === "commit"
        ? "submodule"
        : mode === "120000"
          ? "symlink"
          : "file";
  return kind === "file" && size !== undefined ? { path, type: kind, size } : { path, type: kind };
}

/** The login of a user account, or the slug of an enterprise one. */
function accountLogin(account: unknown): string {
  const named = account as { login?: unknown; slug?: unknown } | null;
  if (typeof named?.login === "string") return named.login;
  return typeof named?.slug === "string" ? named.slug : "";
}

/** `{ ownerType }` for a user or organization owner; nothing for any other type GitHub sends. */
function ownerType(owner: unknown): { ownerType?: AccountType } {
  const type = (owner as { type?: unknown } | null)?.type;
  return type === "User" || type === "Organization" ? { ownerType: type } : {};
}

function statusOf(error: unknown): number | null {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : null;
}

/**
 * Whether GitHub failed (HTTP 5xx) or the connection to it did: Octokit gives a failed `fetch` the
 * status 500. An error of this code has no status, so it never counts.
 */
function isGitHubFault(error: unknown): boolean {
  return (statusOf(error) ?? 0) >= 500;
}

/** A stream's bytes, or a {@link TarballTooLargeError} once they pass `maxBytes`. */
export async function readCapped(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new TarballTooLargeError(maxBytes);
    }
    chunks.push(value);
  }
  // A Buffer is a Uint8Array: no second copy of the archive.
  return Buffer.concat(chunks, total);
}
