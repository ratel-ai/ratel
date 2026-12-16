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
  /** `#123 Title`, else the branch, else `#123`, else the short commit, else the short version id. */
  primary: string;
  /** What `primary` is. */
  kind: "pull_request" | "branch" | "commit" | "id";
  /** The short commit when `primary` names the origin: two builds of one branch differ by it. */
  secondary: string | null;
  /** `primary (secondary)`, for an accessible name. */
  text: string;
  /** Each part in full, with the version id, for a tooltip. */
  title: string;
};

const SHORT_COMMIT = 7;
const SHORT_ID = 8;

/** The label of a version. A star marks a commit with uncommitted changes. */
export function versionLabel(version: VersionLabelInput): VersionLabel {
  const origin = version.origin ?? null;
  const commit = version.commit
    ? `${version.commit.slice(0, SHORT_COMMIT)}${version.dirty ? "*" : ""}`
    : null;
  const id = version.id.slice(0, SHORT_ID);
  const source = originName(origin);
  const primary = source?.name ?? commit ?? id;
  const secondary = source ? commit : null;
  // The tooltip names what the primary left out: the branch of a pull request, the number of a
  // pull request whose branch is shown.
  const parts = [
    source?.name ?? null,
    origin?.branch && source?.kind !== "branch" ? origin.branch : null,
    origin?.pullRequest && source?.kind === "branch" ? `#${origin.pullRequest}` : null,
    commit ? `${commit}${version.dirty ? " (uncommitted changes)" : ""}` : null,
    `version ${id}`,
  ];
  return {
    primary,
    kind: source?.kind ?? (commit ? "commit" : "id"),
    secondary,
    text: secondary ? `${primary} (${secondary})` : primary,
    title: parts.filter((part) => part !== null).join(" · "),
  };
}

function originName(
  origin: VersionOrigin | null,
): { name: string; kind: "pull_request" | "branch" } | null {
  if (!origin) return null;
  if (origin.pullRequest && origin.pullRequestTitle) {
    return { name: `#${origin.pullRequest} ${origin.pullRequestTitle}`, kind: "pull_request" };
  }
  if (origin.branch) return { name: origin.branch, kind: "branch" };
  return origin.pullRequest ? { name: `#${origin.pullRequest}`, kind: "pull_request" } : null;
}
