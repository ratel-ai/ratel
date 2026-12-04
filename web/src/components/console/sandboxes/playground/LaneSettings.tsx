"use client";

import { Button } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverTrigger,
} from "@ratel/design-system/popover";
import { ArrowUpRight, Check, ChevronDown } from "lucide-react";
import Link from "next/link";
import { formatRelativeTime } from "@/lib/synthesis/traces/v2/format";
import type { VersionRow } from "@/lib/views/sandboxes/page-model";
import { sandboxHref } from "@/lib/views/sandboxes/paths";
import type { ParamDraft } from "@/lib/views/sandboxes/run-form";
import { AddParams } from "../AddParams";
import { ParamControl } from "../ParamControl";
import { type LaneIndex, LaneMark } from "./chat";

/**
 * The settings of one lane as one chip of the composer: its version and the params that differ
 * from the defaults of that version. It opens on the versions to choose from and the params.
 */
export function LaneSettings({
  projectId,
  lane,
  showLane,
  ready,
  version,
  params,
  errors,
  disabled,
  now,
  onVersion,
  onParam,
  onRemove,
}: {
  projectId: string;
  lane: LaneIndex;
  showLane: boolean;
  ready: VersionRow[];
  version: VersionRow;
  params: ParamDraft;
  errors: Record<string, string>;
  disabled: boolean;
  now: string;
  onVersion: (versionId: string) => void;
  onParam: (name: string, value: string | boolean) => void;
  onRemove?: () => void;
}) {
  const { spec } = version;
  const changed = spec.params.filter((param) => {
    const value = params[param.name];
    const fallback =
      param.type === "boolean" ? param.default === true : String(param.default ?? "");
    return value !== undefined && value !== fallback;
  });
  const failing = Object.keys(errors).length > 0;
  const newest = version.id === ready[0]?.id;
  const name = showLane ? `Lane ${lane === 0 ? "A" : "B"}` : "Version and params";
  return (
    <Popover>
      <PopoverTrigger
        disabled={disabled}
        aria-label={`${name}: ${shortCommit(version)}`}
        className={cn(
          "inline-flex h-7 max-w-full min-w-0 items-center gap-1.5 rounded-full border bg-app pr-2 pl-1.5 text-xs text-fg-muted outline-none transition-colors duration-120 hover:border-line-active hover:text-fg focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50 data-popup-open:border-line-active data-popup-open:text-fg",
          failing ? "border-danger/60" : "border-line",
          !showLane && "pl-2.5",
        )}
      >
        {showLane ? <LaneMark lane={lane} /> : null}
        <span className="font-mono text-fg">{shortCommit(version)}</span>
        {newest ? <span className="text-fg-subtle">newest</span> : null}
        {changed.length > 0 ? (
          <span className="min-w-0 truncate font-mono text-fg-subtle">
            {changed.map((param) => `${param.name}=${String(params[param.name])}`).join(" ")}
          </span>
        ) : null}
        {failing ? <span className="text-danger">fix params</span> : null}
        <ChevronDown aria-hidden className="size-3.5 shrink-0 text-fg-subtle" />
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        collisionAvoidance={{ fallbackAxisSide: "none" }}
        className="flex max-h-(--available-height) w-96 max-w-[90vw] flex-col p-0"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2">
          {showLane ? <LaneMark lane={lane} /> : null}
          <span className="text-ui font-medium text-fg">{name}</span>
          {onRemove ? (
            <PopoverClose
              render={<Button variant="ghost" size="sm" className="ml-auto -mr-1.5" />}
              onClick={onRemove}
            >
              Remove lane
            </PopoverClose>
          ) : null}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <fieldset className="flex flex-col px-1.5 py-1.5">
            <legend className="px-1.5 pt-1 pb-1.5 text-xs text-fg-subtle">Version</legend>
            <div className="flex max-h-44 flex-col overflow-y-auto">
              {ready.map((candidate) => {
                const chosen = candidate.id === version.id;
                return (
                  <button
                    key={candidate.id}
                    type="button"
                    aria-pressed={chosen}
                    onClick={() => onVersion(candidate.id)}
                    className="grid grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-2 rounded-md px-1.5 py-1.5 text-left outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus aria-pressed:bg-selected"
                  >
                    {chosen ? (
                      <Check aria-hidden className="size-3.5 text-fg" />
                    ) : (
                      <span aria-hidden />
                    )}
                    <span className="flex min-w-0 items-baseline gap-2">
                      <span className="font-mono text-ui text-fg">{shortCommit(candidate)}</span>
                      <span className="truncate font-mono text-xs text-fg-faint">
                        {candidate.id.slice(0, 8)}
                      </span>
                      {candidate.id === ready[0]?.id ? (
                        <span className="text-xs text-fg-subtle">newest</span>
                      ) : null}
                    </span>
                    <span className="text-xs text-fg-subtle" title={candidate.createdAt}>
                      {formatRelativeTime(candidate.createdAt, now)}
                    </span>
                  </button>
                );
              })}
            </div>
          </fieldset>
          <div className="flex flex-col gap-3 border-t border-line px-3 py-3">
            <h4 className="text-xs text-fg-subtle">Parameters</h4>
            {spec.params.length === 0 ? (
              <AddParams sandbox={version.name} />
            ) : (
              spec.params.map((param) => (
                <ParamControl
                  key={param.name}
                  param={param}
                  value={params[param.name] ?? ""}
                  error={errors[param.name] ?? null}
                  onChange={(value) => onParam(param.name, value)}
                />
              ))
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-3 border-t border-line px-3 py-2 text-xs text-fg-subtle">
          <span className="min-w-0 truncate">
            {[
              spec.runMode,
              plural(spec.tools.length, "tool"),
              spec.timeoutSeconds ? `${spec.timeoutSeconds} s timeout` : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
          <Link
            href={`${sandboxHref(projectId, version.name, "configuration")}?version=${version.id}`}
            className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-sm text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
          >
            Configuration
            <ArrowUpRight aria-hidden className="size-3" />
          </Link>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** The commit of a version, short, with a star for uncommitted changes; else its id. */
export function shortCommit(version: Pick<VersionRow, "commit" | "id" | "dirty">): string {
  return `${version.commit?.slice(0, 7) ?? version.id.slice(0, 8)}${version.dirty ? "*" : ""}`;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}
