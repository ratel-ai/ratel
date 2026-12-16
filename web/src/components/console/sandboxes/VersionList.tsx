"use client";

import { Badge } from "@ratel/design-system/badge";
import { Check } from "lucide-react";
import { formatRelativeTime } from "@/lib/synthesis/traces/v2/format";
import type { VersionRow } from "@/lib/views/sandboxes/page-model";
import { VERSION_STATUS } from "./sandbox-status";
import { VersionCommit, VersionName } from "./VersionName";

/**
 * The versions to choose from, newest first: the branch or pull request on the left
 * (`VersionName`); the short commit and version id, "newest", the status of a version that is not
 * ready and when it was pushed on the right. The lane popover of the Playground and the version
 * picker of Configuration share it.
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
            <VersionName version={candidate} withId commit={false} className="text-ui" />
            <span className="flex shrink-0 items-center gap-2 text-xs text-fg-subtle">
              <VersionCommit version={candidate} withId />
              {candidate.id === newestId ? (
                <span className="rounded border border-line px-1 text-[11px]">newest</span>
              ) : null}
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
