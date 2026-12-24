import { and, asc, desc, eq, gte, isNull, lte, sql } from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";
import { storedQuery } from "@/lib/views/alerts/parse-rule";
import { alertEvents, alertRuleDashboards, alertRules } from "@/lib/views/alerts/schema";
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
import type { IncidentEvent } from "@/lib/views/incidents/view";

export type IncidentsDb = Pick<
  ReturnType<typeof getDb>,
  "select" | "insert" | "update" | "delete" | "execute"
>;

/** The state changes an incident's timeline reads at most: a rule flapping to no data and back. */
const MAX_INCIDENT_EVENTS = 200;
/** Rows one prune deletes at most, so a long backlog never makes one long statement. */
const PRUNE_LIMIT = 5_000;

/** The project's incidents, or one rule's: the open ones first, then the newest. */
export async function listIncidents(
  projectId: string,
  db: Pick<IncidentsDb, "select"> = getDb(),
  { limit = MAX_INCIDENTS_LISTED, ruleId }: { limit?: number; ruleId?: string } = {},
): Promise<AlertIncident[]> {
  const rows = await db
    .select()
    .from(alertIncidents)
    .where(
      and(
        eq(alertIncidents.projectId, projectId),
        ruleId === undefined ? undefined : eq(alertIncidents.ruleId, ruleId),
      ),
    )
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

/**
 * The rule's state changes from the incident's fire to its resolution (or now), oldest first, at
 * most `MAX_INCIDENT_EVENTS`. None once the rule is deleted: its history goes with it.
 */
export async function incidentEvents(
  incident: Pick<AlertIncident, "projectId" | "ruleId" | "openedAt" | "resolvedAt">,
  db: Pick<IncidentsDb, "select"> = getDb(),
): Promise<IncidentEvent[]> {
  if (!incident.ruleId) return [];
  return db
    .select({
      at: alertEvents.at,
      fromState: alertEvents.fromState,
      toState: alertEvents.toState,
      value: alertEvents.value,
      notice: alertEvents.notice,
    })
    .from(alertEvents)
    .innerJoin(alertRules, eq(alertRules.id, alertEvents.ruleId))
    .where(
      and(
        eq(alertRules.projectId, incident.projectId),
        eq(alertEvents.ruleId, incident.ruleId),
        gte(alertEvents.at, incident.openedAt),
        incident.resolvedAt ? lte(alertEvents.at, incident.resolvedAt) : undefined,
      ),
    )
    .orderBy(asc(alertEvents.at), asc(alertEvents.id))
    .limit(MAX_INCIDENT_EVENTS);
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
 * values are of another measure, and the peak stays. The queries compare as `storedQuery` reads
 * them, so a rule saved again from an older stored shape still measures the same.
 */
export async function recordIncidentValue(
  tx: Pick<IncidentsDb, "select" | "update">,
  rule: { id: string; query: unknown; operator: AlertOperator; windowMinutes: AlertWindow },
  value: number,
  at: Date,
): Promise<void> {
  const [open] = await tx
    .select({
      id: alertIncidents.id,
      query: alertIncidents.query,
      operator: alertIncidents.operator,
      windowMinutes: alertIncidents.windowMinutes,
      peakValue: alertIncidents.peakValue,
    })
    .from(alertIncidents)
    .where(and(eq(alertIncidents.ruleId, rule.id), isNull(alertIncidents.resolvedAt)));
  if (!open || open.operator !== rule.operator || open.windowMinutes !== rule.windowMinutes) return;
  if (!sameQuery(open.query, rule.query)) return;
  if (open.operator === "above" ? value <= open.peakValue : value >= open.peakValue) return;
  await tx
    .update(alertIncidents)
    .set({ peakValue: value, peakAt: at })
    .where(eq(alertIncidents.id, open.id));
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

/** Two stored queries measure the same: equal as `storedQuery` reads them, or equal as stored. */
function sameQuery(a: unknown, b: unknown): boolean {
  const [readA, readB] = [storedQuery(a).query, storedQuery(b).query];
  if (readA && readB) return JSON.stringify(readA) === JSON.stringify(readB);
  return JSON.stringify(a) === JSON.stringify(b);
}

function readIncident(row: AlertIncidentRow): AlertIncident {
  const { query, ...rest } = row;
  return { ...rest, query: storedQuery(query).query };
}
