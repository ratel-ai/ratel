import { sql } from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";
import type { BoundReadDb } from "@/lib/platform/db/statement-timeout";
import { matchQualityProposals } from "@/lib/synthesis/match-quality/schema";
import { KIND_LABELS } from "@/lib/synthesis/tool-crafter/kinds";
import { toolCraftProposals } from "@/lib/synthesis/tool-crafter/schema";
import type { CraftKind } from "@/lib/synthesis/tool-crafter/types";
import { readAgentFixes } from "@/lib/views/health/issue-judge/store";
import { listArchivedSessionIssues } from "@/lib/views/health/session-issues/stored";
import type { ArchiveFixKind, FixRef } from "./archive";
import { FIX_KIND_LABELS } from "./kinds";
import { sessionFixTitles, sessionIssueFixKind } from "./session-issues";

/**
 * Fixes' "Archived" list (`sessionIssues`): the fixes a person archived, of every kind, each with
 * what "Put back" posts. A drafted change or a rewrite that a newer reading replaced is left out:
 * it cannot be put back, and the newer one is on the list.
 */

export interface ArchivedFix {
  /** Unique on the page. */
  id: string;
  kind: ArchiveFixKind;
  ref: FixRef;
  title: string;
  /** What kind of fix it is, in words. */
  label: string;
  /** ISO time it was archived; null when not known. */
  archivedAt: string | null;
}

/** Archived fixes read at most, per kind. */
export const ARCHIVED_FIXES_READ = 50;

const iso = (value: unknown): string | null => {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string" && value.length > 0) return new Date(value).toISOString();
  return null;
};

/** A project's archived fixes, the newest first. Throws on failure; the page degrades. */
export async function loadArchivedFixes(
  projectId: string,
  db: BoundReadDb = getDb(),
  options: { agentFixes?: boolean } = {},
): Promise<ArchivedFix[]> {
  const [sessions, drafts, rewrites, agentFixes] = await Promise.all([
    listArchivedSessionIssues(projectId, db),
    // The newest run's archived drafts, one per change (kind and tools).
    db.execute(sql`
      select distinct on (kind, (select array_agg(t order by t) from unnest(source_tool_ids) t))
        id, kind, source_tool_ids, updated_at
      from ${toolCraftProposals}
      where project_id = ${projectId} and status = 'dismissed'
        and run_id = (select run_id from ${toolCraftProposals} where project_id = ${projectId} order by created_at desc limit 1)
      order by kind, (select array_agg(t order by t) from unnest(source_tool_ids) t), updated_at desc
      limit ${ARCHIVED_FIXES_READ}
    `),
    // Archived rewrites no newer draft of the same entry replaced.
    db.execute(sql`
      select id, entry_name, updated_at from ${matchQualityProposals} as p
      where p.project_id = ${projectId} and p.status = 'dismissed'
        and not exists (
          select 1 from ${matchQualityProposals} as other
          where other.project_id = p.project_id and other.entry_id = p.entry_id and other.id <> p.id
            and (other.created_at > p.created_at or other.status = 'pending')
        )
      order by p.updated_at desc
      limit ${ARCHIVED_FIXES_READ}
    `),
    // The Project Agent's archived fixes (`sessionIssueModel`): asked only with the switch on.
    options.agentFixes ? readAgentFixes(projectId, db, { archived: true }) : Promise.resolve([]),
  ]);
  const fixes: ArchivedFix[] = [];
  for (const archived of sessions) {
    if (archived.fixArchivedAt === null) continue;
    const kind = sessionIssueFixKind(archived.issue);
    if (!kind) continue;
    fixes.push({
      id: `session:${archived.issue.id}`,
      kind: "session_fix",
      ref: { kind: "session_fix", issueIds: [archived.issue.id] },
      title: sessionFixTitles(archived.issue, kind, archived.issue.toolIds).title,
      label: FIX_KIND_LABELS[kind],
      archivedAt: new Date(archived.fixArchivedAt).toISOString(),
    });
  }
  for (const row of agentFixes) {
    const id = `session:${row.rowId}`;
    // A rule's own fix for the same issue is the one archived.
    if (fixes.some((fix) => fix.id === id)) continue;
    fixes.push({
      id,
      kind: "session_fix",
      ref: { kind: "session_fix", issueIds: [row.rowId] },
      title: row.finding.fix.what,
      label: FIX_KIND_LABELS.agent_fix,
      archivedAt: row.fixArchivedAt,
    });
  }
  for (const row of drafts.rows as {
    id: string;
    kind: string;
    source_tool_ids: string[];
    updated_at: unknown;
  }[]) {
    const label = KIND_LABELS[row.kind as CraftKind] ?? "Drafted change";
    fixes.push({
      id: `craft:${row.id}`,
      kind: "drafted_fix",
      ref: { kind: "drafted_fix", proposalId: row.id },
      title: `${label}: ${row.source_tool_ids.join(", ")}`,
      label: "Drafted change",
      archivedAt: iso(row.updated_at),
    });
  }
  for (const row of rewrites.rows as { id: string; entry_name: string; updated_at: unknown }[]) {
    fixes.push({
      id: `rewrite:${row.id}`,
      kind: "rewrite",
      ref: { kind: "rewrite", proposalId: row.id },
      title: `Rewrite the description of ${row.entry_name}`,
      label: "Description rewrite",
      archivedAt: iso(row.updated_at),
    });
  }
  return fixes.sort((a, b) => (b.archivedAt ?? "").localeCompare(a.archivedAt ?? ""));
}
