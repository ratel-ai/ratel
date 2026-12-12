"use client";

import { setFixArchivedAction } from "@/app/(console)/project/[projectId]/improvement/fixes/actions";
import { ArchivedList } from "@/components/console/archive/ArchivedList";
import type { ArchivedFix } from "@/lib/views/fixes/archived";

/** Fixes' "Archived (N)": every kind of archived fix, with "Unarchive" (`sessionIssues`). */
export function ArchivedFixes({
  projectId,
  archived,
  now,
}: {
  projectId: string;
  archived: readonly ArchivedFix[];
  now: string;
}) {
  return (
    <ArchivedList
      items={archived}
      noun="fix"
      now={now}
      putBack={(fix) => setFixArchivedAction(projectId, fix.ref, false)}
    />
  );
}
