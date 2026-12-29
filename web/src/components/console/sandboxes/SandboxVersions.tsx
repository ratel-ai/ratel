"use client";

import { Badge } from "@ratel/design-system/badge";
import { cn } from "@ratel/design-system/cn";
import { Section } from "@ratel/design-system/section";
import { EmptyState } from "@ratel/design-system/states";
import { Box, ChevronDown } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { formatRelativeTime } from "@/lib/synthesis/traces/v2/format";
import type { VersionRow } from "@/lib/views/sandboxes/page-model";
import { sandboxHref } from "@/lib/views/sandboxes/paths";
import { olderOfOriginIds } from "@/lib/views/sandboxes/version-label";
import { OnlyByIdBadge } from "./OnlyByIdBadge";
import { VERSION_STATUS } from "./sandbox-status";
import { VersionName } from "./VersionName";

/**
 * Each pushed version with its commit and its build state, the newest first. Only the newest push
 * of a branch or pull request names it; an older one is named by its commit.
 */
export function SandboxVersions({
  projectId,
  versions,
  now,
}: {
  projectId: string;
  versions: VersionRow[];
  now: string;
}) {
  const older = olderOfOriginIds(versions);
  return (
    <Section
      title="Versions"
      description="A version never changes. A push makes a new one. A run by name takes no version of a pull request or of another branch."
    >
      {versions.length === 0 ? (
        <EmptyState
          icon={Box}
          title="No version yet"
          description="Push a sandbox from your repository and it shows here."
        />
      ) : (
        <div className="@container overflow-hidden rounded-lg border border-line bg-raised">
          <div
            aria-hidden
            className="hidden gap-4 border-b border-line px-4 py-2 text-xs text-fg-subtle @3xl:grid @3xl:grid-cols-[minmax(0,1fr)_6.5rem_minmax(0,12rem)_6rem_4.5rem]"
          >
            <span>Commit</span>
            <span>Status</span>
            <span>Configuration</span>
            <span className="text-right">Pushed</span>
            <span />
          </div>
          <ul className="divide-y divide-line">
            {versions.map((version) => (
              <VersionItem
                key={version.id}
                projectId={projectId}
                version={version}
                byCommit={older.has(version.id)}
                now={now}
              />
            ))}
          </ul>
        </div>
      )}
    </Section>
  );
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

/**
 * One version as a row: the commit and its id, the state, what `ratel.yaml` declares, when it
 * was pushed, and its logs on demand. A failed version says why under its commit.
 */
function VersionItem({
  projectId,
  version,
  byCommit,
  now,
}: {
  projectId: string;
  version: VersionRow;
  byCommit: boolean;
  now: string;
}) {
  const [open, setOpen] = useState(false);
  const status = VERSION_STATUS[version.status];
  const { spec, smoke } = version;
  const logs = [
    smoke?.logs ? { key: "smoke", label: "Smoke check", text: smoke.logs } : null,
    version.buildLog ? { key: "build", label: "Build", text: version.buildLog } : null,
  ].filter((entry) => entry !== null);
  const [shown, setShown] = useState(logs[0]?.key ?? null);
  const log = logs.find((entry) => entry.key === shown) ?? logs[0];
  const smokeCode = smoke && !smoke.ok ? smoke.error.code : null;
  return (
    <li className="flex flex-col">
      <div className="grid grid-cols-[minmax(0,1fr)_auto_4.5rem] items-center gap-x-4 gap-y-2 px-4 py-3 @3xl:grid-cols-[minmax(0,1fr)_6.5rem_minmax(0,12rem)_6rem_4.5rem] @3xl:gap-y-1">
        <div className="col-span-2 flex min-w-0 flex-col gap-0.5 @3xl:col-span-1">
          <span className="flex min-w-0 items-baseline gap-2">
            {version.commit || version.origin ? (
              <VersionName version={version} byCommit={byCommit} className="text-ui" />
            ) : (
              <span className="font-mono text-ui text-fg">No commit</span>
            )}
            <OnlyByIdBadge version={version} />
            {version.dirty ? (
              <span className="shrink-0 text-xs text-warning">uncommitted changes</span>
            ) : null}
          </span>
          <code className="truncate font-mono text-xs text-fg-faint" title={version.id}>
            {version.id.slice(0, 8)}
          </code>
          {version.reason || smokeCode ? (
            <p className="text-xs text-fg-muted">
              {version.reason}
              {version.reason && smokeCode ? " " : null}
              {smokeCode ? (
                <span className="whitespace-nowrap">
                  Smoke check: <code className="font-mono">{smokeCode}</code>
                </span>
              ) : null}
            </p>
          ) : null}
        </div>
        <span className="justify-self-end @3xl:justify-self-start">
          <Badge tone={status.tone}>{status.label}</Badge>
        </span>
        <Link
          href={`${sandboxHref(projectId, version.name, "configuration")}?version=${version.id}`}
          className="w-fit max-w-full text-xs text-fg-muted underline-offset-2 hover:text-fg hover:underline"
        >
          <span className="font-mono">{spec.runMode}</span> ·{" "}
          <span className="whitespace-nowrap">{count(spec.tools.length, "tool")}</span> ·{" "}
          <span className="whitespace-nowrap">{count(spec.params.length, "param")}</span>
        </Link>
        <span
          className="text-right text-xs whitespace-nowrap text-fg-subtle"
          title={version.createdAt}
        >
          {formatRelativeTime(version.createdAt, now)}
        </span>
        <span className="justify-self-end">
          {logs.length > 0 ? (
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen((current) => !current)}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-fg-muted outline-none hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
            >
              Logs
              <ChevronDown
                aria-hidden
                className={cn(
                  "size-3.5 transition-transform duration-150 motion-reduce:transition-none",
                  open && "rotate-180",
                )}
              />
            </button>
          ) : null}
        </span>
      </div>
      {open && log ? (
        <div className="flex flex-col gap-2 border-t border-line bg-rail/40 px-4 py-3">
          {logs.length > 1 ? (
            <div className="flex gap-1">
              {logs.map((entry) => (
                <button
                  key={entry.key}
                  type="button"
                  aria-pressed={entry.key === log.key}
                  onClick={() => setShown(entry.key)}
                  className="rounded-md px-2 py-0.5 text-xs text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus aria-pressed:bg-selected aria-pressed:text-fg"
                >
                  {entry.label}
                </button>
              ))}
            </div>
          ) : null}
          <pre className="max-h-80 overflow-auto rounded-md border border-line bg-rail p-3 font-mono text-xs whitespace-pre-wrap text-fg-muted">
            {log.text}
          </pre>
        </div>
      ) : null}
    </li>
  );
}
