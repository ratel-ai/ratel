"use client";

import { Badge } from "@ratel/design-system/badge";
import { cn } from "@ratel/design-system/cn";
import { Popover, PopoverContent, PopoverTrigger } from "@ratel/design-system/popover";
import { ChevronDown } from "lucide-react";
import { useState } from "react";
import type { VersionRow } from "@/lib/views/sandboxes/page-model";
import { repeatedVersionIds, versionLabel } from "@/lib/views/sandboxes/version-label";
import { VERSION_STATUS } from "./sandbox-status";
import { VersionList } from "./VersionList";
import { VersionName } from "./VersionName";
import { shortCommit, useVersionSource } from "./version-source";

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
  const newest = version.id === versions[0]?.id;
  const source = useVersionSource();
  const withId = source && repeatedVersionIds(versions).has(version.id);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label={`Version: ${source ? versionLabel(version, { withId }).text : shortCommit(version)}`}
        className={cn(
          "inline-flex h-8 items-center gap-2 rounded-lg border border-line bg-raised pr-2 pl-3 text-ui text-fg-muted outline-none transition-colors duration-120 hover:border-line-active hover:text-fg focus-visible:ring-2 focus-visible:ring-focus data-popup-open:border-line-active data-popup-open:text-fg",
          source && "max-w-full min-w-0",
        )}
      >
        {source ? (
          <VersionName version={version} withId={withId} className="max-w-64" />
        ) : (
          <span className="font-mono text-fg">{shortCommit(version)}</span>
        )}
        {newest ? (
          <span className={cn("text-xs text-fg-subtle", source && "shrink-0")}>newest</span>
        ) : null}
        {version.status === "ready" ? null : (
          <Badge tone={VERSION_STATUS[version.status].tone}>
            {VERSION_STATUS[version.status].label}
          </Badge>
        )}
        <ChevronDown aria-hidden className={cn("size-3.5 text-fg-subtle", source && "shrink-0")} />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-96 max-w-[90vw] p-1.5">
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
