import { cn } from "@ratel/design-system/cn";
import { type VersionLabelInput, versionLabel } from "@/lib/views/sandboxes/version-label";
import { VersionIcon } from "./VersionIcon";

/**
 * The name of a version on one line, after a GitHub icon: its branch with the number of its pull
 * request (`fix/refunds (#123)`), a pull request with no known branch (`#123`), a branch, else the
 * commit (muted when the version has no origin) or the id. `byCommit` (`olderOfOriginIds`: a newer
 * version of the same origin carries the branch) names it by its commit, in the normal colour. Then its short commit (a star for uncommitted changes) and, with
 * `withId`, its short version id, both small and faint. A long name truncates; the tooltip has it
 * all, with the pull request title. `commit={false}` leaves the commit and id out, for a row that
 * shows them on its right (`VersionCommit`). The version picker and list, the Playground lanes and
 * replies use it. A list shows the id always, a chip when its name repeats in the list.
 */
export function VersionName({
  version,
  withId = false,
  byCommit = false,
  commit = true,
  className,
}: {
  version: VersionLabelInput;
  withId?: boolean;
  byCommit?: boolean;
  commit?: boolean;
  className?: string;
}) {
  const label = versionLabel(version, { withId, byCommit });
  return (
    <span className={cn("flex min-w-0 items-baseline gap-1.5", className)} title={label.title}>
      <VersionIcon kind={label.kind} />
      <span
        className={cn(
          "truncate",
          label.kind === "pull_request" ? "text-fg" : "font-mono",
          (label.kind === "branch" || label.byCommit) && "text-fg",
          (label.kind === "commit" || label.kind === "id") && !label.byCommit && "text-fg-muted",
        )}
      >
        {label.primary}
      </span>
      {label.pullRequest ? (
        <span className="shrink-0 text-fg-muted">
          (<b className="font-semibold text-fg">#{label.pullRequest}</b>)
        </span>
      ) : null}
      {commit ? <VersionCommit version={version} withId={withId} byCommit={byCommit} /> : null}
    </span>
  );
}

/** The short commit and, with `withId`, the short version id of a version: small, faint, mono. */
export function VersionCommit({
  version,
  withId = false,
  byCommit = false,
  className,
}: {
  version: VersionLabelInput;
  withId?: boolean;
  byCommit?: boolean;
  className?: string;
}) {
  const { secondary, id } = versionLabel(version, { withId, byCommit });
  if (!secondary && !id) return null;
  return (
    <span
      className={cn(
        "flex shrink-0 items-baseline gap-1.5 font-mono text-[11px] text-fg-faint",
        className,
      )}
    >
      {secondary ? <span>{secondary}</span> : null}
      {id ? <span>{id}</span> : null}
    </span>
  );
}
