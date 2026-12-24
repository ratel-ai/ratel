"use client";

import { Badge } from "@ratel/design-system/badge";
import { Popover, PopoverContent, PopoverTrigger } from "@ratel/design-system/popover";
import { ChevronDown } from "lucide-react";
import { useState } from "react";
import type { VersionRow } from "@/lib/views/sandboxes/page-model";
import {
  olderOfOriginIds,
  repeatedVersionIds,
  versionLabel,
} from "@/lib/views/sandboxes/version-label";
import { VERSION_STATUS } from "./sandbox-status";
import { VersionList } from "./VersionList";
import { VersionName } from "./VersionName";

/** The version a page shows, as a chip that opens on the versions to choose from. */
export function VersionPicker({
  versions,
  version,
  now,
  onChoose,
}: {
  versions: readonly VersionRow[];
  version: VersionRow;
  now: string;
  onChoose: (versionId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const older = olderOfOriginIds(versions);
  const byCommit = older.has(version.id);
  const withId = repeatedVersionIds(versions, older).has(version.id);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label={`Version: ${versionLabel(version, { withId, byCommit }).text}`}
        className="inline-flex h-8 max-w-full min-w-0 items-center gap-2 rounded-lg border border-line bg-raised pr-2 pl-3 text-ui text-fg-muted outline-none transition-colors duration-120 hover:border-line-active hover:text-fg focus-visible:ring-2 focus-visible:ring-focus data-popup-open:border-line-active data-popup-open:text-fg"
      >
        <VersionName version={version} withId={withId} byCommit={byCommit} className="max-w-80" />
        {version.status === "ready" ? null : (
          <Badge tone={VERSION_STATUS[version.status].tone}>
            {VERSION_STATUS[version.status].label}
          </Badge>
        )}
        <ChevronDown aria-hidden className="size-3.5 shrink-0 text-fg-subtle" />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[28rem] max-w-[90vw] p-1.5">
        <VersionList
          versions={versions}
          chosenId={version.id}
          now={now}
          onChoose={(id) => {
            setOpen(false);
            if (id !== version.id) onChoose(id);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
