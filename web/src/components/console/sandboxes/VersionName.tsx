import { cn } from "@ratel/design-system/cn";
import { type VersionLabelInput, versionLabel } from "@/lib/views/sandboxes/version-label";

/**
 * The name of a version on one line: its pull request or branch, then its short commit (a star for
 * uncommitted changes); else the commit or the id. A long name truncates; the tooltip has it all.
 * The version picker and list, the Playground lanes and replies use it. `withId` adds the short
 * version id: a list shows it always, a chip when its name repeats in the list.
 */
export function VersionName({
  version,
  withId = false,
  className,
}: {
  version: VersionLabelInput;
  withId?: boolean;
  className?: string;
}) {
  const label = versionLabel(version, { withId });
  return (
    <span className={cn("flex min-w-0 items-baseline gap-1.5", className)} title={label.title}>
      <span className={cn("truncate text-fg", label.kind !== "pull_request" && "font-mono")}>
        {label.primary}
      </span>
      {label.secondary ? (
        <span className="shrink-0 font-mono text-fg-subtle">{label.secondary}</span>
      ) : null}
      {label.id ? <span className="shrink-0 font-mono text-fg-faint">{label.id}</span> : null}
    </span>
  );
}
