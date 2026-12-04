"use client";

import { Badge } from "@ratel/design-system/badge";
import { Check } from "lucide-react";
import { formatRelativeTime } from "@/lib/synthesis/traces/v2/format";
import type { VersionRow } from "@/lib/views/sandboxes/page-model";
import { VERSION_STATUS } from "./sandbox-status";

/**
 * The versions to choose from, newest first: the commit, the id, when it was pushed, and the
 * status of a version that is not ready. The lane popover of the Playground and the version picker
 * of Configuration share it.
 */
export function VersionList({
  versions,
  chosenId,
  now,
  onChoose,
}: {
  versions: readonly VersionRow[];
  chosenId: string;
  now: string;
  onChoose: (versionId: string) => void;
}) {
  const newestId = versions[0]?.id;
  return (
    <div className="flex max-h-44 flex-col overflow-y-auto">
      {versions.map((candidate) => {
        const chosen = candidate.id === chosenId;
        return (
          <button
            key={candidate.id}
            type="button"
            aria-pressed={chosen}
            onClick={() => onChoose(candidate.id)}
            className="grid grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-2 rounded-md px-1.5 py-1.5 text-left outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus aria-pressed:bg-selected"
          >
            {chosen ? <Check aria-hidden className="size-3.5 text-fg" /> : <span aria-hidden />}
            <span className="flex min-w-0 items-baseline gap-2">
              <span className="font-mono text-ui text-fg">{shortCommit(candidate)}</span>
              <span className="truncate font-mono text-xs text-fg-faint">
                {candidate.id.slice(0, 8)}
              </span>
              {candidate.id === newestId ? (
                <span className="text-xs text-fg-subtle">newest</span>
              ) : null}
            </span>
            <span className="flex items-center gap-2 text-xs text-fg-subtle">
              {candidate.status === "ready" ? null : (
                <Badge tone={VERSION_STATUS[candidate.status].tone}>
                  {VERSION_STATUS[candidate.status].label}
                </Badge>
              )}
              <span title={candidate.createdAt}>
                {formatRelativeTime(candidate.createdAt, now)}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** The commit of a version, short, with a star for uncommitted changes; else its id. */
export function shortCommit(version: Pick<VersionRow, "commit" | "id" | "dirty">): string {
  return `${version.commit?.slice(0, 7) ?? version.id.slice(0, 8)}${version.dirty ? "*" : ""}`;
}
