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
import { agentHref } from "@/lib/agents/paths";
import { PROBLEM_GROUP_LABELS } from "@/lib/readings/trace-problems/groups";
import { shortId } from "@/lib/synthesis/traces/v2/format";
import { type FoundIssueRow, foundByAgent } from "@/lib/views/health/issue-judge/found-rows";
import {
  checkSentence,
  findingMark,
  INVESTIGATION_LINK,
} from "@/lib/views/health/issue-judge/shown";
import { issueSessionHref } from "@/lib/views/health/session-issues/paths";

const LINK =
  "rounded-sm font-mono text-fg-muted outline-none underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-focus";
const TEXT_LINK =
  "rounded-sm text-fg-muted outline-none underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-focus";

/**
 * Issues Ratel's agent found in a sweep and a count over the runs proved (`sessionIssueModel`):
 * not counted in calls and outside the Pareto sentence. A Hypothesis with no cause and no fix
 * until its investigation's cause passes its check; then its cause, fix and the link to the
 * investigation. Each opens its sessions, and can be archived.
 */
export function FoundIssues({
  projectId,
  rows,
  days,
  archive,
}: {
  projectId: string;
  rows: readonly FoundIssueRow[];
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
  const archiveRow = (row: FoundIssueRow) => {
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
    <section className="flex flex-col gap-2" data-found-issues={shown.length}>
      <div className="flex flex-col gap-0.5">
        <h2 className="text-sm font-medium text-fg">Found by Ratel's agent</h2>
        <p className="text-xs text-fg-subtle">
          Issues the agent found by reading runs, each proven by a count over the runs. Not counted
          in calls, and with no cause or fix until one is checked on your traces.
        </p>
      </div>
      <ul className="flex flex-col rounded-lg border border-line">
        {shown.map((row) => (
          <li
            key={row.id}
            className="flex flex-col gap-1.5 border-b border-line px-3 py-2.5 last:border-b-0"
            data-found-issue={row.subjectKey}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 flex-col gap-0.5">
                <p className="text-sm text-fg">{row.title}</p>
                <p className="text-ui text-fg-muted">{row.problem}</p>
              </div>
              {archive ? (
                <ArchiveButton data-found-archive="" onClick={() => archiveRow(row)} />
              ) : null}
            </div>
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-muted">
              <span>{PROBLEM_GROUP_LABELS[row.group]}</span>
              <span aria-hidden>·</span>
              <span data-found-by-agent="">{foundByAgent(row.yes, row.asked)}</span>
              <span aria-hidden>·</span>
              <span data-not-counted="">Not counted in calls</span>
              {row.finding ? null : <Badge>Hypothesis</Badge>}
            </p>
            {row.finding ? (
              <div className="flex flex-col gap-1" data-found-finding="">
                <p className="text-sm text-fg" data-found-cause="">
                  {row.finding.cause}{" "}
                  <span className="text-fg-muted tabular-nums">
                    ({checkSentence(row.finding.counts)})
                  </span>
                </p>
                {row.finding.fix ? (
                  <p className="text-sm text-fg" data-found-fix="">
                    Fix: {row.finding.fix.what}
                  </p>
                ) : null}
                <p className="text-xs text-fg-subtle" data-finding-mark="">
                  {findingMark(row.finding)}
                  {row.finding.agentThreadId ? (
                    <>
                      {" · "}
                      <Link
                        href={agentHref(projectId, row.finding.agentThreadId)}
                        prefetch={false}
                        className={TEXT_LINK}
                        data-finding-investigation={row.finding.agentThreadId}
                      >
                        {INVESTIGATION_LINK}
                      </Link>
                    </>
                  ) : null}
                </p>
              </div>
            ) : null}
            {row.sessionIds.length > 0 ? (
              <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs" data-found-sessions="">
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
