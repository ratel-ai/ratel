"use client";

import { Badge } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { toast } from "@ratel/design-system/toast";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { setIssueArchivedAction } from "@/app/(console)/project/[projectId]/improvement/fixes/actions";
import { ArchiveButton } from "@/components/console/archive/ArchiveButton";
import { useUntilRead } from "@/components/console/archive/use-until-read";
import { PROBLEM_GROUP_LABELS } from "@/lib/readings/trace-problems/groups";
import { shortId } from "@/lib/synthesis/traces/v2/format";
import { type ReadIssueRow, readByModel } from "@/lib/views/health/issue-judge/read-questions";
import { issueSessionHref } from "@/lib/views/health/session-issues/paths";

const LINK =
  "rounded-sm font-mono text-fg-muted outline-none underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-focus";

/**
 * Issues only reading a run can find (`sessionIssueModel`): a fixed yes or no question a model
 * answered yes to in enough runs. Each is a Hypothesis with no cause and no fix, not counted in
 * calls and outside the Pareto sentence; it opens its sessions, and can be archived.
 */
export function ReadIssues({
  projectId,
  rows,
  days,
  archive,
}: {
  projectId: string;
  rows: readonly ReadIssueRow[];
  days: number;
  /** Archiving is on (`sessionIssues`). */
  archive: boolean;
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  // Until the list is read again: a Put back under Archived then shows its row at once.
  const [gone, setGone] = useUntilRead<ReadonlySet<string>>(rows, () => new Set());
  const shown = rows.filter((row) => !gone.has(row.id));
  if (shown.length === 0) return null;
  const archiveRow = (row: ReadIssueRow) => {
    setGone((before) => new Set(before).add(row.id));
    startTransition(async () => {
      const outcome = await setIssueArchivedAction(
        projectId,
        { kind: "session_issue", issueKind: row.kind, subjectKey: row.subjectKey },
        true,
      );
      if (!outcome.ok) {
        setGone((before) => {
          const next = new Set(before);
          next.delete(row.id);
          return next;
        });
        toast({
          title: "Couldn't archive the issue",
          description: outcome.message,
          tone: "danger",
        });
        return;
      }
      toast({ title: "Issue archived", description: "Find it under Archived to unarchive it." });
      router.refresh();
    });
  };
  return (
    <section className="flex flex-col gap-2" data-read-issues={shown.length}>
      <div className="flex flex-col gap-0.5">
        <h2 className="text-sm font-medium text-fg">Read by a model</h2>
        <p className="text-xs text-fg-subtle">
          Fixed yes or no questions asked about runs. Not counted in calls, and with no cause or fix
          until one is checked on your traces.
        </p>
      </div>
      <ul className="flex flex-col rounded-lg border border-line">
        {shown.map((row) => (
          <li
            key={row.id}
            className="flex flex-col gap-1.5 border-b border-line px-3 py-2.5 last:border-b-0"
            data-read-issue={row.subjectKey}
          >
            <div className="flex items-start justify-between gap-3">
              <p className="text-sm text-fg">{row.statement}</p>
              {archive ? (
                <ArchiveButton data-read-archive="" onClick={() => archiveRow(row)} />
              ) : null}
            </div>
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-muted">
              <span>{PROBLEM_GROUP_LABELS[row.group]}</span>
              <span aria-hidden>·</span>
              <span data-read-by-model="">{readByModel(row.yes, row.asked)}</span>
              <span aria-hidden>·</span>
              <span data-not-counted="">Not counted in calls</span>
              <Badge>Hypothesis</Badge>
            </p>
            {row.sessionIds.length > 0 ? (
              <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs" data-read-sessions="">
                {row.sessionIds.map((sessionId) => (
                  <Link
                    key={sessionId}
                    href={issueSessionHref(projectId, sessionId, { issue: row.id, days })}
                    prefetch={false}
                    className={LINK}
                  >
                    {shortId(sessionId, 18, 6)}
                  </Link>
                ))}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
