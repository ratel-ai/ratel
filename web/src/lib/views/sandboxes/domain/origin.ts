/**
 * Where the commit of a version came from: its branch and its pull request, as the push or the
 * build that made the version recorded them. Never looked up from the commit alone: one commit can
 * be on many branches and pull requests. All null for a version with no such record.
 */
export type VersionOrigin = {
  branch: string | null;
  pullRequest: number | null;
  /** Set only with `pullRequest`. */
  pullRequestTitle: string | null;
};

/** Git refuses a ref name over 255 bytes on most file systems. */
export const MAX_BRANCH_CHARS = 255;
/** The first line of a pull request title, cut: the same cap as `repository_commits.title`. */
export const MAX_TITLE_CHARS = 200;
/** `pull_request` is an `integer` column. */
const MAX_PULL_REQUEST = 2_147_483_647;
const DETACHED = "HEAD";
const BRANCH_PREFIX = "refs/heads/";
// biome-ignore lint/suspicious/noControlCharactersInRegex: the control characters are what it finds
const CONTROL = /[\u0000-\u001f\u007f]/g;

/**
 * The origin in the `git` of a push body (protocol `sandbox/v1`). `ratel push --ci` sends `branch`,
 * `pullRequest` and `title`: the pull request title on a pull request event, else the commit
 * subject, so `title` is kept only with a valid `pullRequest`. A plain `ratel push` sends only
 * `commit` and `dirty`. Each field is read on its own: a value of the wrong type or over its limit
 * is dropped, and never refuses the push. A detached HEAD is no branch. Null when no field is left.
 */
export function versionOriginOf(git: unknown): VersionOrigin | null {
  if (!git || typeof git !== "object") return null;
  const sent = git as Record<string, unknown>;
  return originOf(sent.branch, sent.pullRequest, sent.title);
}

/** The origin that a build row recorded from its GitHub event, read with the same limits. */
export function buildOriginOf(build: VersionOrigin): VersionOrigin | null {
  return originOf(build.branch, build.pullRequest, build.pullRequestTitle);
}

function originOf(branchSent: unknown, pullRequestSent: unknown, titleSent: unknown) {
  const branch = branchOf(branchSent);
  const pullRequest = pullRequestOf(pullRequestSent);
  const pullRequestTitle = pullRequest === null ? null : titleOf(titleSent);
  if (branch === null && pullRequest === null) return null;
  return { branch, pullRequest, pullRequestTitle };
}

function branchOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let name = value.trim();
  if (name.startsWith(BRANCH_PREFIX)) name = name.slice(BRANCH_PREFIX.length);
  if (!name || name === DETACHED || name.length > MAX_BRANCH_CHARS) return null;
  CONTROL.lastIndex = 0;
  return CONTROL.test(name) ? null : name;
}

function pullRequestOf(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value > 0 &&
    value <= MAX_PULL_REQUEST
    ? value
    : null;
}

function titleOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const line = value.split("\n", 1)[0].replace(CONTROL, "").trim().slice(0, MAX_TITLE_CHARS);
  return line || null;
}
