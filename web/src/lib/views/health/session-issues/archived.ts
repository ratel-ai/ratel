import { and, desc, eq } from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";
import type { BoundReadDb } from "@/lib/platform/db/statement-timeout";
import { SIGNAL_KIND_TITLES } from "@/lib/readings/trace-signals/claims";
import { traceSignals } from "@/lib/readings/trace-signals/schema";
import { SIGNAL_KINDS, type SignalKind } from "@/lib/readings/trace-signals/view";

/**
 * Agent health's archived issues (`sessionIssues`): the signals a person hid (`muted`), of every
 * kind, for "Archived (N)" under the one list. A signal run keeps them muted.
 */

export interface ArchivedHealthIssue {
  /** The row id the one list gives Agent health's issues. */
  id: string;
  signalId: string;
  title: string;
  /** What it is about: its tool, task or subject. */
  subject: string;
  /** ISO time it was hidden; null when not known. */
  archivedAt: string | null;
}

/** Archived Agent health issues read at most. */
export const ARCHIVED_HEALTH_READ = 200;

/** A project's archived Agent health issues, the newest first. Throws on failure. */
export async function loadArchivedHealthIssues(
  projectId: string,
  db: BoundReadDb = getDb(),
): Promise<ArchivedHealthIssue[]> {
  const rows = await db
    .select({
      id: traceSignals.id,
      kind: traceSignals.kind,
      subjectKey: traceSignals.subjectKey,
      acknowledgedAt: traceSignals.acknowledgedAt,
    })
    .from(traceSignals)
    .where(and(eq(traceSignals.projectId, projectId), eq(traceSignals.status, "muted")))
    .orderBy(desc(traceSignals.acknowledgedAt), traceSignals.id)
    .limit(ARCHIVED_HEALTH_READ);
  return rows.flatMap((row) => {
    const kind = SIGNAL_KINDS.find((one): one is SignalKind => one === row.kind);
    if (!kind) return [];
    return [
      {
        id: `health:${row.id}`,
        signalId: row.id,
        title: SIGNAL_KIND_TITLES[kind],
        subject: row.subjectKey,
        archivedAt: row.acknowledgedAt?.toISOString() ?? null,
      },
    ];
  });
}
