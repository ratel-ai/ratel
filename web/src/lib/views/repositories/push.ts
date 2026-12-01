import { z } from "zod";
import type { FlagSubject } from "@/lib/contracts/feature-flags";
import type { PushedCommitInput } from "./store";

/**
 * Build path B, the CI path (the App comes first, decision app-first): the customer's CI (a
 * GitHub Actions workflow) runs `ratel push --ci` on each commit. Next to today's `git: { commit, dirty }`, the push says
 * which repository, branch and pull request the commit is on, what it compares against, and sends
 * the diff (`git.diff`, `git diff base...head`), so no GitHub App is needed to know what changed.
 * GitHub gives no secrets to a fork's workflow, so a fork cannot push: forks stay out on their own.
 *
 * The push API (the eval core's `POST /api/v1/sandboxes/versions`) calls `recordPush` once the
 * version exists; it never fails the push.
 *
 * The repository id the push sends is a claim of the key's project, not a link: the row stays in
 * that project, and only the App's installation check links a repository (docs/github-repositories.md).
 */

const sha = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);

/** The git details `ratel push` sends from CI; the first two are what it sends today. */
export const pushedGitSchema = z.object({
  commit: sha,
  dirty: z.boolean(),
  repository: z.object({ id: z.number().int().positive(), fullName: z.string().min(1).max(200) }),
  branch: z.string().min(1).max(255),
  pullRequest: z.number().int().positive().nullish(),
  baseCommit: sha.nullish(),
  title: z.string().max(10_000).optional(),
  author: z.string().max(100).nullish(),
  /** `git diff <base>...<commit>`; the server keeps it up to `MAX_DIFF_BYTES`. */
  diff: z.string().optional(),
  /** The CLI left the diff out: it was over its cap. */
  diffTruncated: z.boolean().optional(),
});

/**
 * A diff over this is not kept: the commit runs every eval. Half the push API's 1 MiB body, so a
 * push with a diff at the cap still fits.
 */
export const MAX_DIFF_BYTES = 524_288;

export type PushDeps = {
  enabled(subject: FlagSubject): Promise<boolean>;
  recordPushedCommit(input: PushedCommitInput): Promise<{ id: string }>;
  /**
   * Queues again the pull request checks that wait for the image of this commit (`before-after/`).
   * Without it, the drain step finds them.
   */
  resumeChecks?(input: { projectId: string; repositoryId: number; sha: string }): Promise<unknown>;
  /** Logs why the git details of a CI push are refused: ids, the reason and field names only. */
  log?(fields: Record<string, unknown>, message: string): void;
};

export type PushInput = {
  organizationId: string;
  projectId: string;
  versionId: string;
  /** The push body's `git`, as sent, with its diff. */
  git: unknown;
};

export type PushResult = { recorded: true; commitId: string } | { recorded: false; reason: string };

export async function recordPush(input: PushInput, deps: PushDeps): Promise<PushResult> {
  const subject = { organizationId: input.organizationId, projectId: input.projectId };
  if (!(await deps.enabled(subject).catch(() => false))) {
    return { recorded: false, reason: "flag off" };
  }
  const sent = input.git;
  if (!sent || typeof sent !== "object" || !("repository" in sent)) {
    return { recorded: false, reason: "no repository" };
  }
  // From here the push is a CI push: a refusal is logged, so a lost PR check has a cause.
  const refuse = (reason: string, extra: Record<string, unknown> = {}): PushResult => {
    deps.log?.(
      {
        project_id: input.projectId,
        version_id: input.versionId,
        ...repositoryIdOf(sent.repository),
        reason,
        ...extra,
      },
      "pushed commit not recorded",
    );
    return { recorded: false, reason };
  };
  const parsed = pushedGitSchema.safeParse(sent);
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map((issue) => issue.path.join(".")))];
    return refuse("invalid git details", { fields });
  }
  const git = parsed.data;
  if (git.dirty) return refuse("uncommitted changes");

  const diff = git.diff ?? null;
  const tooLarge = diff !== null && Buffer.byteLength(diff) > MAX_DIFF_BYTES;
  const { id } = await deps.recordPushedCommit({
    projectId: input.projectId,
    repositoryId: git.repository.id,
    sha: git.commit,
    baseSha: git.baseCommit ?? null,
    branch: git.branch,
    pullRequest: git.pullRequest ?? null,
    title: (git.title ?? "").split("\n", 1)[0].slice(0, 200),
    author: git.author ?? null,
    sandboxVersionId: input.versionId,
    diff: tooLarge ? null : diff,
    diffTruncated: tooLarge || git.diffTruncated === true,
  });
  // The commit is recorded: a check that does not start now starts from the drain step.
  await deps
    .resumeChecks?.({
      projectId: input.projectId,
      repositoryId: git.repository.id,
      sha: git.commit,
    })
    .catch(() => undefined);
  return { recorded: true, commitId: id };
}

/** The repository id a push claims, when it is one: never another value of the push. */
function repositoryIdOf(repository: unknown): { repository_id?: number } {
  const id =
    repository && typeof repository === "object" && "id" in repository ? repository.id : null;
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0 ? { repository_id: id } : {};
}
