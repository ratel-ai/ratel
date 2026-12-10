"use client";

import { setIssueArchivedAction } from "@/app/(console)/project/[projectId]/improvement/fixes/actions";
import { type ArchivedItem, ArchivedList } from "@/components/console/archive/ArchivedList";
import { PROBLEM_GROUP_LABELS } from "@/lib/readings/trace-problems/groups";
import type { IssueRef } from "@/lib/views/fixes/archive";
import type { ArchivedIssues as Archived } from "@/lib/views/health/session-issues/one-list";
import { issueTitle, shortToolName } from "./effects";

type Item = ArchivedItem & { ref: IssueRef };

/** The issues archived from the list, session issues and Agent health's, each with "Put back" (`issueArchive`). */
export function archivedIssueItems(archived: Archived): Item[] {
  const session = archived.session.map(
    (row): Item => ({
      id: row.id,
      ref: { kind: "session_issue", issueKind: row.kind, subjectKey: row.subjectKey },
      title: row.toolIds[0]
        ? `${issueTitle(row)} · ${shortToolName(row.toolIds[0])}`
        : issueTitle(row),
      label: PROBLEM_GROUP_LABELS[row.group],
      archivedAt: row.archivedAt || null,
    }),
  );
  const health = archived.health.map(
    (issue): Item => ({
      id: issue.id,
      ref: { kind: "health_issue", signalId: issue.signalId },
      title: `${issue.title} · ${issue.subject}`,
      label: "Agent health",
      archivedAt: issue.archivedAt,
    }),
  );
  const reads = (archived.reads ?? []).map(
    (row): Item => ({
      id: row.id,
      ref: { kind: "session_issue", issueKind: row.kind, subjectKey: row.subjectKey },
      title: row.statement,
      label: `${PROBLEM_GROUP_LABELS[row.group]} · read by a model`,
      archivedAt: row.archivedAt,
    }),
  );
  const found = (archived.found ?? []).map(
    (row): Item => ({
      id: row.id,
      ref: { kind: "session_issue", issueKind: row.kind, subjectKey: row.subjectKey },
      title: row.title,
      label: `${PROBLEM_GROUP_LABELS[row.group]} · found by Ratel's agent`,
      archivedAt: row.archivedAt,
    }),
  );
  return [...session, ...health, ...reads, ...found].sort((a, b) =>
    (b.archivedAt ?? "").localeCompare(a.archivedAt ?? ""),
  );
}

/** "Archived (N)" under the issue list. */
export function ArchivedIssues({
  projectId,
  archived,
  now,
}: {
  projectId: string;
  archived: Archived;
  now: string;
}) {
  return (
    <ArchivedList
      items={archivedIssueItems(archived)}
      noun="issue"
      now={now}
      putBack={(item) => setIssueArchivedAction(projectId, item.ref, false)}
    />
  );
}
