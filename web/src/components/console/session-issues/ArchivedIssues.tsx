"use client";

import { setIssueArchivedAction } from "@/app/(console)/project/[projectId]/improvement/fixes/actions";
import { type ArchivedItem, ArchivedList } from "@/components/console/archive/ArchivedList";
import { PROBLEM_GROUP_LABELS } from "@/lib/readings/trace-problems/groups";
import type { IssueRef } from "@/lib/views/fixes/archive";
import { archivedHealthGroups } from "@/lib/views/health/session-issues/archived-groups";
import type { ArchivedIssues as Archived } from "@/lib/views/health/session-issues/one-list";
import { issueTitle, shortToolName } from "./effects";

/** `ref` is the first of `refs`; Put back puts every one of `refs` back. */
type Item = ArchivedItem & { ref: IssueRef; refs: readonly IssueRef[] };

/** The issues archived from the list, session issues and Agent health's, each with "Put back" (`sessionIssues`). */
export function archivedIssueItems(archived: Archived): Item[] {
  const one = (ref: IssueRef) => ({ ref, refs: [ref] });
  const session = archived.session.map(
    (row): Item => ({
      id: row.id,
      ...one({ kind: "session_issue", issueKind: row.kind, subjectKey: row.subjectKey }),
      title: row.toolIds[0]
        ? `${issueTitle(row)} · ${shortToolName(row.toolIds[0])}`
        : issueTitle(row),
      label: PROBLEM_GROUP_LABELS[row.group],
      archivedAt: row.archivedAt || null,
    }),
  );
  // One item per kind, as the list shows one row per kind: archiving a row archives each issue it
  // stands for, and one Put back returns the row whole.
  const health = archivedHealthGroups(archived.health).map((group): Item => {
    const [first] = group;
    const refs = group.map(
      (issue): IssueRef => ({ kind: "health_issue", signalId: issue.signalId }),
    );
    return {
      id: first!.id,
      ref: refs[0]!,
      refs,
      title:
        group.length === 1
          ? `${first!.title} · ${first!.subject}`
          : `${first!.title} · ${first!.subject} and ${group.length - 1} more`,
      label: "Agent health",
      archivedAt: group.reduce<string | null>(
        (latest, issue) =>
          issue.archivedAt && (!latest || issue.archivedAt > latest) ? issue.archivedAt : latest,
        null,
      ),
    };
  });
  const reads = (archived.reads ?? []).map(
    (row): Item => ({
      id: row.id,
      ...one({ kind: "session_issue", issueKind: row.kind, subjectKey: row.subjectKey }),
      title: row.statement,
      label: `${PROBLEM_GROUP_LABELS[row.group]} · read by a model`,
      archivedAt: row.archivedAt,
    }),
  );
  const found = (archived.found ?? []).map(
    (row): Item => ({
      id: row.id,
      ...one({ kind: "session_issue", issueKind: row.kind, subjectKey: row.subjectKey }),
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
      putBack={async (item) => {
        for (const ref of item.refs) {
          const outcome = await setIssueArchivedAction(projectId, ref, false);
          if (!outcome.ok) return outcome;
        }
        return { ok: true };
      }}
    />
  );
}
