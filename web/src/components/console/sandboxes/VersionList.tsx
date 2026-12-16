"use client";

import { Badge } from "@ratel/design-system/badge";
import { cn } from "@ratel/design-system/cn";
import { Check } from "lucide-react";
import { formatRelativeTime } from "@/lib/synthesis/traces/v2/format";
import type { VersionRow } from "@/lib/views/sandboxes/page-model";
import { VERSION_STATUS } from "./sandbox-status";
import { VersionName } from "./VersionName";
import { shortCommit, useVersionSource } from "./version-source";

/**
 * The versions to choose from, newest first: the pull request or branch with the commit and the
 * short version id (`VersionName`), when it was pushed, and the status of a version that is not ready. The lane popover of the Playground and the version picker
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
  const source = useVersionSource();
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
              {source ? (
                <VersionName version={candidate} withId className="text-ui" />
              ) : (
                <>
                  <span className="font-mono text-ui text-fg">{shortCommit(candidate)}</span>
                  <span className="truncate font-mono text-xs text-fg-faint">
                    {candidate.id.slice(0, 8)}
                  </span>
                </>
              )}
              {candidate.id === newestId ? (
                <span className={cn("text-xs text-fg-subtle", source && "shrink-0")}>newest</span>
              ) : null}
            </span>
            <span
              className={cn("flex items-center gap-2 text-xs text-fg-subtle", source && "shrink-0")}
            >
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
