import type { VersionOrigin } from "./domain/origin";

/**
 * The name of a sandbox version that a person reads: the console (the version picker and list,
 * the Playground lanes, composer and replies) and the MCP tool `sandbox_list` use this one rule.
 * Pure, so a client component can import it.
 */
export type VersionLabelInput = {
  id: string;
  /** Null when the push had no git information. */
  commit: string | null;
  dirty: boolean;
  origin?: VersionOrigin | null;
};

export type VersionLabel = {
  /** The branch, else `#123` (a pull request with no known branch), else the short commit, else the short version id. */
  primary: string;
  /** What `primary` is: the console shows a GitHub icon for each. */
  kind: "pull_request" | "branch" | "commit" | "id";
  /** The number of the pull request of the branch that `primary` names, shown after it as `(#123)`. */
  pullRequest: number | null;
  /**
   * True when the version has an origin but its commit names it (`byCommit`): a newer version of
   * the same origin carries the branch or pull request. `text` and `title` still name the origin.
   */
  byCommit: boolean;
  /** The short commit when `primary` names the origin: two builds of one branch differ by it. */
  secondary: string | null;
  /**
   * The short version id, with `withId`: two versions with the same name and commit (two pushes of
   * one dirty HEAD, two CI runs of one pull request) differ only by it. Null when `primary` is it.
   */
  id: string | null;
  /**
   * `primary (#123 Title), secondary, version id`, for an accessible name and the MCP tools. With
   * `byCommit`: `commit, branch (#123 Title), version id`.
   */
  text: string;
  /** Each part in full, with the pull request title and the version id, for a tooltip. */
  title: string;
};

const SHORT_COMMIT = 7;
const SHORT_ID = 8;

/**
 * The label of a version. A branch names it, with the number of its pull request after it; a pull
 * request with no known branch, its number; else the commit; else the version id. The pull request
 * title stays out of the visible name: `text` and `title` keep it. A star marks a commit with
 * uncommitted changes. `byCommit` (the console, for a version that `olderOfOriginIds` names) names
 * a version with an origin and a commit by its commit: only the newest of an origin shows it.
 */
export function versionLabel(
  version: VersionLabelInput,
  options: { withId?: boolean; byCommit?: boolean } = {},
): VersionLabel {
  const origin = version.origin ?? null;
  const commit = version.commit
    ? `${version.commit.slice(0, SHORT_COMMIT)}${version.dirty ? "*" : ""}`
    : null;
  const id = version.id.slice(0, SHORT_ID);
  const branch = origin?.branch || null;
  const pullRequest = origin?.pullRequest || null;
  const pullRequestName = pullRequest
    ? [`#${pullRequest}`, origin?.pullRequestTitle].filter(Boolean).join(" ")
    : null;
  const originName =
    branch && pullRequestName ? `${branch} (${pullRequestName})` : (pullRequestName ?? branch);
  const byCommit = Boolean(options.byCommit && originName && commit);
  const source = byCommit ? null : (branch ?? (pullRequest ? `#${pullRequest}` : null));
  const primary = source ?? commit ?? id;
  const kind = source ? (branch ? "branch" : "pull_request") : commit ? "commit" : "id";
  const secondary = source ? commit : null;
  const shownId = options.withId && kind !== "id" ? id : null;
  const name = byCommit ? `${primary}, ${originName}` : source ? (originName ?? primary) : primary;
  const parts = [
    pullRequestName,
    branch,
    commit ? `${commit}${version.dirty ? " (uncommitted changes)" : ""}` : null,
    `version ${id}`,
  ];
  return {
    primary,
    kind,
    pullRequest: source && branch ? pullRequest : null,
    byCommit,
    secondary,
    id: shownId,
    text: [name, secondary, shownId ? `version ${shownId}` : null]
      .filter((part) => part !== null)
      .join(", "),
    title: parts.filter((part) => part !== null).join(" · "),
  };
}

/**
 * The ids of the versions of a list whose visible name repeats there: show their id (`withId`) so that
 * each row, lane and accessible name stays distinct. The console passes `byCommit`
 * (`olderOfOriginIds`); the MCP tools, which name each origin, do not.
 */
export function repeatedVersionIds(
  versions: readonly VersionLabelInput[],
  byCommit: ReadonlySet<string> = new Set(),
): Set<string> {
  // The visible parts only: `text` has the pull request title, which the visible name leaves out.
  const byName = new Map<string, string[]>();
  for (const version of versions) {
    const { primary, pullRequest, secondary } = versionLabel(version, {
      byCommit: byCommit.has(version.id),
    });
    const name = JSON.stringify([primary, pullRequest, secondary]);
    byName.set(name, [...(byName.get(name) ?? []), version.id]);
  }
  return new Set([...byName.values()].filter((ids) => ids.length > 1).flat());
}

/**
 * The ids of the versions of a list, newest first, that are not the newest of their origin (the
 * same branch or the same pull request): the console names them by their commit
 * (`versionLabel` with `byCommit`), so that a branch shows once, on its newest push.
 */
export function olderOfOriginIds(versions: readonly VersionLabelInput[]): Set<string> {
  // A push may know the branch, the pull request or both: either key ties it to its origin.
  const seen = new Set<string>();
  const older = new Set<string>();
  for (const version of versions) {
    const keys = originKeys(version.origin ?? null);
    if (keys.some((key) => seen.has(key))) older.add(version.id);
    for (const key of keys) seen.add(key);
  }
  return older;
}

function originKeys(origin: VersionOrigin | null): string[] {
  return [
    origin?.branch ? `branch:${origin.branch}` : null,
    origin?.pullRequest ? `pull_request:${origin.pullRequest}` : null,
  ].filter((key) => key !== null);
}
