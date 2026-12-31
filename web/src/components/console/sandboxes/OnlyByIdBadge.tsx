import { Badge } from "@ratel/design-system/badge";
import type { VersionRow } from "@/lib/views/sandboxes/page-model";

/**
 * Marks a version that a run by name never takes (`domain/by-name.ts`): its pull request, else its
 * branch. Nothing for any other version.
 */
export function OnlyByIdBadge({ version }: { version: Pick<VersionRow, "onlyById" | "origin"> }) {
  if (!version.onlyById) return null;
  const { pullRequest = null } = version.origin ?? {};
  return (
    <span
      className="shrink-0"
      title="Not on the default branch: a run by name never uses it. Give its id to run it."
    >
      <Badge tone="info">{pullRequest ? `Pull request #${pullRequest}` : "Other branch"}</Badge>
    </span>
  );
}
