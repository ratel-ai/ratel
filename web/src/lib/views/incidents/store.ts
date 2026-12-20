import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";
import { storedQuery } from "@/lib/views/alerts/parse-rule";
import { alertRuleDashboards } from "@/lib/views/alerts/schema";
import type { AlertOperator, AlertWindow } from "@/lib/views/alerts/types";
import { relatedDashboards } from "@/lib/views/incidents/related";
import { type AlertIncidentRow, alertIncidents } from "@/lib/views/incidents/schema";
import {
  type AlertIncident,
  INCIDENT_HISTORY_DAYS,
  type IncidentResolution,
  MAX_INCIDENTS_LISTED,
  type RelatedDashboard,
} from "@/lib/views/incidents/types";

export type IncidentsDb = Pick<
  ReturnType<typeof getDb>,
  "select" | "insert" | "update" | "delete" | "execute"
>;

/** Rows one prune deletes at most, so a long backlog never makes one long statement. */
const PRUNE_LIMIT = 5_000;

/** The project's incidents: the open ones first, then the newest. */
export async function listIncidents(
  projectId: string,
  db: Pick<IncidentsDb, "select"> = getDb(),
  limit: number = MAX_INCIDENTS_LISTED,
): Promise<AlertIncident[]> {
  const rows = await db
    .select()
    .from(alertIncidents)
    .where(eq(alertIncidents.projectId, projectId))
    .orderBy(
      sql`${alertIncidents.resolvedAt} is null desc`,
      desc(alertIncidents.openedAt),
      asc(alertIncidents.id),
    )
    .limit(limit);
  return rows.map(readIncident);
}

/** One incident of the project, with its related dashboards when asked. */
export async function getIncident(
  projectId: string,
  id: string,
  db: Pick<IncidentsDb, "select"> = getDb(),
  { related = false }: { related?: boolean } = {},
): Promise<(AlertIncident & { related?: RelatedDashboard[] }) | null> {
  const [row] = await db
    .select()
    .from(alertIncidents)
    .where(and(eq(alertIncidents.projectId, projectId), eq(alertIncidents.id, id)));
  if (!row) return null;
  const incident = readIncident(row);
  if (!related) return incident;
  const pinned = incident.ruleId
    ? await db
        .select({ id: alertRuleDashboards.dashboardId })
        .from(alertRuleDashboards)
        .where(eq(alertRuleDashboards.ruleId, incident.ruleId))
    : [];
  return {
    ...incident,
    related: await relatedDashboards(
      projectId,
      incident.query,
      pinned.map(({ id: dashboardId }) => dashboardId),
      db,
    ),
  };
}

/** What a fire tells of its rule. */
export interface IncidentFire {
  projectId: string;
  ruleId: string;
  ruleName: string;
  query: unknown;
  operator: AlertOperator;
  threshold: number;
  windowMinutes: AlertWindow;
  value: number;
  at: Date;
  fireEventId: string;
}

/**
 * Open the incident of a fire, in the transaction of its `alert_events` row. An incident still open
 * is resolved first (`recovered`, with no recovery event): the rule did not fire meanwhile, as when
 * a process of an older release wrote its recovery. A rule has one open incident at most.
 */
export async function openIncident(
  tx: Pick<IncidentsDb, "insert" | "update">,
  fire: IncidentFire,
): Promise<string | null> {
  const { value, at, ...rest } = fire;
  await resolveIncident(tx, fire.ruleId, { at, resolution: "recovered" });
  const [row] = await tx
    .insert(alertIncidents)
    .values({ ...rest, openedAt: at, fireValue: value, peakValue: value, peakAt: at })
    .onConflictDoNothing({
      target: alertIncidents.ruleId,
      where: sql`${alertIncidents.resolvedAt} is null`,
    })
    .returning({ id: alertIncidents.id });
  return row?.id ?? null;
}

/**
 * A value read while the rule's incident is open: the peak moves when the value is worse. Only
 * while the rule still measures what fired: after an edit of its query, operator or window, its
 * values are of another measure, and the peak stays.
 */
export async function recordIncidentValue(
  tx: Pick<IncidentsDb, "update">,
  rule: { id: string; query: unknown; operator: AlertOperator; windowMinutes: AlertWindow },
  value: number,
  at: Date,
): Promise<void> {
  await tx
    .update(alertIncidents)
    .set({ peakValue: value, peakAt: at })
    .where(
      and(
        eq(alertIncidents.ruleId, rule.id),
        isNull(alertIncidents.resolvedAt),
        eq(alertIncidents.operator, rule.operator),
        eq(alertIncidents.windowMinutes, rule.windowMinutes),
        sql`${alertIncidents.query} = ${JSON.stringify(rule.query)}::jsonb`,
        sql`case ${alertIncidents.operator} when 'above' then ${value} > ${alertIncidents.peakValue} else ${value} < ${alertIncidents.peakValue} end`,
      ),
    );
}

/**
 * Resolve the rule's open incident, in the transaction of its recovery or of the rule's delete.
 * Null when it has none: a rule that fired before incidents existed may have none.
 */
export async function resolveIncident(
  tx: Pick<IncidentsDb, "update">,
  ruleId: string,
  {
    at,
    resolution,
    recoveryEventId = null,
  }: {
    at: Date;
    resolution: IncidentResolution;
    recoveryEventId?: string | null;
  },
): Promise<string | null> {
  const [row] = await tx
    .update(alertIncidents)
    .set({ resolvedAt: at, resolution, recoveryEventId })
    .where(and(eq(alertIncidents.ruleId, ruleId), isNull(alertIncidents.resolvedAt)))
    .returning({ id: alertIncidents.id });
  return row?.id ?? null;
}

/**
 * Retention: one bounded batch of the incidents resolved more than `INCIDENT_HISTORY_DAYS` ago,
 * the oldest first. An open incident is never pruned. Returns the rows deleted.
 */
export async function pruneIncidents(
  { now = () => new Date(), limit = PRUNE_LIMIT }: { now?: () => Date; limit?: number } = {},
  db: Pick<IncidentsDb, "execute"> = getDb(),
): Promise<number> {
  const before = new Date(now().getTime() - INCIDENT_HISTORY_DAYS * 86_400_000);
  const result = await db.execute(sql`
    delete from ${alertIncidents}
    where id in (
      select id from ${alertIncidents}
      where ${alertIncidents.resolvedAt} < ${before.toISOString()}::timestamptz
      order by ${alertIncidents.resolvedAt}
      limit ${limit}
    )
    returning id
  `);
  return result.rows.length;
}

function readIncident(row: AlertIncidentRow): AlertIncident {
  const { query, ...rest } = row;
  return { ...rest, query: storedQuery(query).query };
}
